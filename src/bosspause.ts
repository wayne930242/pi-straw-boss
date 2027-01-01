import { holdAway, PauseRefusal } from './away.ts';
import type { PauseRefused } from './contracts/pause.ts';
import type { Locale } from './locale.ts';
import { awayCommand, localTime } from './parkboard.ts';
import { line } from './safetext.ts';
import { untilOf } from './todo/deadline.ts';
import { DAY } from './waitparking.ts';

// `/boss pause` and `/boss resume` (docs/specs/2027-01-01-one-pause.md): 掛起 and 繼續 in the terminal, the boss's typed input only, like every /boss command. The list with its two groups is `/boss board away` (parkboard.ts).

export const PAUSE_ARGUMENTS: Record<string, string> = {
	pause: 'Pause a conversation that is put away, until you continue it or until a time: pause <name or id> [until <ISO time>] [-- why]',
	resume: 'Continue paused work now, whoever paused it: resume <name or id> [-- what to do there]',
};
const WHY: Record<NonNullable<PauseRefused['why']>, Record<Locale, string>> = {
	gone: { en: 'Nothing paused goes by that name. /boss board away lists them.', 'zh-TW': '沒有叫這個名字的掛起工作。用 /boss board away 看清單。' },
	running: { en: 'Its tab is open. A running main cannot be paused yet: close its tab, or let it wait, and then pause it.', 'zh-TW': '它的分頁還開著。執行中的主代理還不能掛起；等它收起來以後再掛起。' },
	busy: { en: 'sb is handling it just now. Press again in a minute.', 'zh-TW': 'sb 正在處理它，一分鐘後再按。' },
	closed: { en: 'That tab has wrapped: it has nothing to pause.', 'zh-TW': '這個分頁已經收工，沒有東西可以掛起。' },
	open: { en: 'You did not pause it: it waits for its own condition.', 'zh-TW': '它不是你掛起的，正在等自己的條件。' },
};
const BAD_TIME = { en: 'The time is an ISO time ahead of now, at most 30 days: until 2027-01-02T08:00', 'zh-TW': '時間要寫成 ISO 格式，在現在之後、30 天以內，例如 until 2027-01-02T08:00' };
const USAGE = { en: 'Name the work: /boss resume <name or id> [-- what to do there]', 'zh-TW': '要寫出是哪一件：/boss resume <名稱或代號> [-- 要它做什麼]' };

/** `<name or id> [until <time>] [-- why]`. */
export function parsePause(rest: string) {
	const cut = / ?-- /.exec(rest), head = cut ? rest.slice(0, cut.index) : rest, why = cut ? rest.slice(cut.index + cut[0].length).trim() : '';
	const at = /(?:^|\s)until\s+(\S.*)$/.exec(head);
	return { who: (at ? head.slice(0, at.index) : head).trim(), ...(at && { time: at[1]!.trim() }), ...(why && { why }) };
}
/** Runs the command when `text` is one of the two; the answer, or undefined for any other line. `open`: the sessions that are open now, with their names. */
export async function runPause(text: string, d: { dir: string; lang: Locale; now: number; me: string; open(): Promise<readonly { id: string; name?: string }[]>; sweep(): void }): Promise<string | undefined> {
	const m = /^(pause|resume)(?:\s+([\s\S]*))?$/.exec(text);
	if (!m) return;
	const rest = (m[2] ?? '').trim();
	if (m[1] === 'resume') return rest ? awayCommand(d.dir, 'wake', rest, d.now, d.sweep) : USAGE[d.lang];
	const { who, time, why } = parsePause(rest), until = time === undefined ? undefined : untilOf(time);
	if (time !== undefined && (until === undefined || until <= d.now || until > d.now + 30 * DAY)) return BAD_TIME[d.lang];
	try {
		const live = await d.open(), open = (q: string) => q === d.me || live.some(s => s.id === q || s.name?.toLowerCase() === q.toLowerCase());
		const { name } = holdAway(d.dir, who || d.me, { until, ...(why && { why: line(why).slice(0, 300) }), open }, d.now);
		return d.lang === 'zh-TW' ? `已把「${line(name)}」掛起。${until === undefined ? '你按繼續它才會回來。' : `${localTime(until)} 會自己繼續。`}在那之前別的事不會叫醒它，訊息會先留著。`
			: `${line(name)} is paused. ${until === undefined ? 'It comes back when you continue it.' : `It continues by itself at ${localTime(until)}.`} Until then nothing else opens it, and messages to it are kept.`;
	} catch (error) {
		return error instanceof PauseRefusal ? WHY[error.why][d.lang] : (error as Error).message;
	}
}
