import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import { localeOf } from './locale.ts';
import { shortTime } from './parkboard.ts';
import { phrase } from './server/phrase.ts';
import type { Kit } from './state.ts';
import type { Parked } from './waitparking.ts';

// The one line above the editor from the moment a close is accepted until the tab is gone: a tab that shortens its conversation for a minute looked stuck, and he typed into it (2026-12-29).

/** `wrap`: closes for good. `away`: closes and comes back. `draft`: waits for the words in his box. `answer`: answers what he sent first. `command`: waits for a command he runs. `read`: leaves that answer, or what the command showed, on the screen for a minute. */
export type ClosePhase = 'wrap' | 'away' | 'draft' | 'command' | 'answer' | 'read';
type Back = Pick<Parked, 'until' | 'links' | 'why'>;
/** A reason cut shorter than this many columns says nothing. */
const WHY_MIN = 8;

const WORDS = {
	en: {
		wrap: () => 'Closing this tab after this answer · typing holds it',
		notes: ' · shortening the conversation takes up to a minute · typing holds it', brief: ' · shortens ~1 min · typing holds it',
		back: (time: string, sooner: boolean) => `Closing this tab · back ${sooner ? 'by' : 'at'} ${time}${sooner ? ' or sooner' : ''}`,
		soon: (time: string, sooner: boolean) => `Closing, back ${sooner ? 'by' : 'at'} ${time}`, bare: 'Closing this tab', why: ' for: ',
		draft: () => 'Waiting for your draft: send it, or clear it to close',
		command: () => 'Waiting for your command; this tab closes after that',
		answer: () => 'Answering you first; this tab closes after that',
		read: () => 'This tab closes in about a minute · typing holds it',
		stale: 'Your draft stood for 30 minutes, so this tab stays open.',
		noResult: 'No command result after 30 minutes, so this tab stays open.',
	},
	'zh-TW': {
		wrap: () => '這個分頁講完就關 · 你打字時不會關',
		notes: ' · 縮短對話最多一分鐘 · 你打字時不會關', brief: ' · 縮短對話約 1 分 · 打字就不關',
		back: (time: string, sooner: boolean) => `正在收起這個分頁 · ${sooner ? '最晚 ' : ''}${time} 回來`,
		soon: (time: string, sooner: boolean) => `收起中 · ${time} ${sooner ? '前' : ''}回來`, bare: '收起中', why: '，等：',
		draft: () => '先等你的草稿：送出就先回答你，清空就收起這個分頁',
		command: () => '先等你的指令跑完，再收起這個分頁',
		answer: () => '先回答你，答完再收起這個分頁',
		read: () => '大約一分鐘後收起這個分頁 · 你打字時不會關',
		stale: '草稿放了 30 分鐘沒動，這個分頁就不收了。',
		noResult: '等了 30 分鐘還沒有指令結果，這個分頁就不收了。',
	},
};

export function closeLine({ cfg, s, guiDir }: Kit) {
	let shown: string | undefined;
	/** The whole line where it fits. A narrower pane gets the brief one, and there only the reason is cut: what shortening and typing do must stay readable. */
	const away = (back: Back) => {
		const w = words(), time = shortTime(back.until, cfg.now()), sooner = back.links.length > 0, why = phrase(back.why, 40);
		const full = `${w.back(time, sooner)}${w.why}${why}${w.notes}`, soon = w.soon(time, sooner);
		return (width: number) => {
			if (visibleWidth(full) <= width) return full;
			const room = width - visibleWidth(soon + w.why + w.brief);
			if (room >= WHY_MIN) return `${soon}${w.why}${truncateToWidth(why, room, '…')}${w.brief}`;
			return visibleWidth(soon + w.brief) <= width ? soon + w.brief : w.bare + w.brief;
		};
	};
	const words = () => WORDS[localeOf(cfg.env, guiDir)];
	const put = (text?: string, fit = (_width: number) => text ?? '') => {
		if (text === shown) return;
		shown = text;
		try { if (s.hasUI) s.ui?.setWidget?.('straw-boss-closing', text === undefined ? undefined : (_tui, theme) => ({ render: width => [theme.fg('warning', truncateToWidth(fit(width), width))], invalidate() {} })); } catch { /* the session is already gone */ }
	};
	return {
		show(phase: ClosePhase, back?: Back) {
			if (phase === 'away') return back ? put(JSON.stringify(back), away(back)) : put(words().bare + words().notes);
			put(words()[phase]());
		},
		clear: () => put(),
		stale: () => words().stale,
		noResult: () => words().noResult,
	};
}
