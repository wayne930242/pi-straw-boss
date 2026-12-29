import { truncateToWidth } from '@earendil-works/pi-tui';
import { localeOf } from './locale.ts';
import { shortTime } from './parkboard.ts';
import { phrase } from './server/phrase.ts';
import type { Kit } from './state.ts';
import type { Parked } from './waitparking.ts';

// The one line above the editor from the moment a close is accepted until the tab is gone: a tab that shortens its conversation for a minute looked stuck, and he typed into it (2026-12-29).

/** `wrap`: closes for good. `away`: closes and comes back. `draft`: waits for the words in his box. `answer`: answers what he sent first. `read`: leaves that answer on the screen for a minute. */
export type ClosePhase = 'wrap' | 'away' | 'draft' | 'answer' | 'read';
type Back = Pick<Parked, 'until' | 'links' | 'why'>;

const WORDS = {
	en: {
		wrap: () => 'Closing this tab after this answer · typing holds it',
		away: (back?: string) => `Closing this tab${back ? ` · ${back}` : ''} · shortening the conversation takes up to a minute · typing holds it`,
		back: (time: string, why: string, sooner: boolean) => `${sooner ? 'back by' : 'back at'} ${time}${sooner ? ' or sooner,' : ''} for: ${why}`,
		draft: () => 'This tab waits for your draft: send it and you are answered first, clear it and the tab closes',
		answer: () => 'Answering you first; this tab closes after that',
		read: () => 'This tab closes in about a minute · typing holds it',
		stale: 'Your draft stood for 30 minutes, so this tab stays open.',
	},
	'zh-TW': {
		wrap: () => '這個分頁講完就關 · 你打字時不會關',
		away: (back?: string) => `正在收起這個分頁${back ? ` · ${back}` : ''} · 縮短對話最多一分鐘 · 你打字時不會關`,
		back: (time: string, why: string, sooner: boolean) => `${sooner ? '最晚 ' : ''}${time} 回來，等：${why}`,
		draft: () => '先等你的草稿：送出就先回答你，清空就收起這個分頁',
		answer: () => '先回答你，答完再收起這個分頁',
		read: () => '大約一分鐘後收起這個分頁 · 你打字時不會關',
		stale: '草稿放了 30 分鐘沒動，這個分頁就不收了。',
	},
};

export function closeLine({ cfg, s, guiDir }: Kit) {
	let shown: string | undefined;
	const words = () => WORDS[localeOf(cfg.env, guiDir)];
	const put = (text?: string) => {
		if (text === shown) return;
		shown = text;
		try { if (s.hasUI) s.ui?.setWidget?.('straw-boss-closing', text === undefined ? undefined : (_tui, theme) => ({ render: width => [theme.fg('warning', truncateToWidth(text, width))], invalidate() {} })); } catch { /* the session is already gone */ }
	};
	return {
		show(phase: ClosePhase, back?: Back) {
			const w = words();
			put(phase === 'away' ? w.away(back && w.back(shortTime(back.until, cfg.now()), phrase(back.why, 40), back.links.length > 0)) : w[phase]());
		},
		clear: () => put(),
		stale: () => words().stale,
	};
}
