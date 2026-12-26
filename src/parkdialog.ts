import { truncateToWidth } from '@earendil-works/pi-tui';
import { asBoss } from './autoscope.ts';
import type { Here } from './heremark.ts';
import type { Ask } from './host.ts';
import { terminalOnlyOpts } from './intercept.ts';
import { every } from './lanface.ts';
import { localeOf } from './locale.ts';
import { ROUND, deferBoss, keepAnswer, roundHours, roundsToday, waitingForBoss } from './parkboss.ts';
import { parkedCard } from './parkcard.ts';
import { commandRecord } from './seat.ts';
import { line } from './safetext.ts';
import type { Kit } from './state.ts';
import { QUIET_MS, watchDialog } from './waitask.ts';
import { waitUi } from './waitcmd.ts';
import { HOUR } from './waitparking.ts';

/** A server wake is not the boss's input. Never hold up the holder's turn for this local dialog. */
export function parkedQuestions({ pi, s, guiDir: dir, me, cfg, tell }: Kit, here: Here, present: () => boolean, ask?: Ask) {
	let open: AbortController | undefined;
	pi.on('session_shutdown', () => { open?.abort(); });
	pi.on('message_start', ({ message }, ctx) => {
		if (open || message.role !== 'custom' || message.customType !== 'intercom_message' || !ctx.hasUI) return;
		const m = message.details as { message?: { content?: { text?: string } }; bodyText?: string } | undefined;
		const text = m?.message?.content?.text ?? m?.bodyText;
		if (typeof text !== 'string' || !text.startsWith(ROUND)) return;
		const key = text.slice(ROUND.length), ready = () => s.command?.held() && !s.autoOn() && !s.remoteOrigin && !s.closing && !s.stopped;
		const free = () => ready() && roundHours(cfg.now()) && present() && !ctx.ui.getEditorText?.().trim();
		if (!key || !free()) return;
		const ac = open = new AbortController(), opts = { ...terminalOnlyOpts(), signal: ac.signal };
		const lang = localeOf(cfg.env, dir), zh = lang === 'zh-TW';
		const acts = zh ? ['好了', '還沒', '不用了'] : ['Done', 'Not yet', 'Drop it'];
		void asBoss(() => here(async () => {
			const now = cfg.now(), rounds = roundsToday(dir, now), seat = commandRecord(dir);
			const rows = waitingForBoss(dir).filter(r => r.park.boss!.next <= now && now < r.park.until);
			if (!free() || ac.signal.aborted || rounds.length >= 2 || !rows.some(r => r.park.boss!.round === key && r.park.boss!.owner === me())) return;
			seat.write({ ...seat.read(), rounds: [...rounds, now] });
			for (const row of rows) deferBoss(dir, row, now, now + 3 * HOUR);
			const remaining = new Set(rows);
			const refresh = () => {
				const waiting = waitingForBoss(dir);
				for (const r of remaining) if (!waiting.some(w => w.file === r.file && w.ended.at === r.ended.at)) remaining.delete(r);
				return remaining.size;
			};
			let touched = now;
			const off = ctx.ui.onTerminalInput?.(() => { touched = cfg.now(); });
			const stop = watchDialog(cfg.face?.every ?? every, () => {
				if (!ready() || cfg.now() - touched >= QUIET_MS || !refresh()) ac.abort();
			});
			try {
				while (!ac.signal.aborted && free() && refresh()) {
					const choices = [...remaining].flatMap(r => (r.park.boss!.card ? [zh ? '查看卡片' : 'View card', acts[1]!] : acts).map((act, i) => ({ r, i, act })));
					const full = [...remaining].map(r => `${rows.indexOf(r) + 1}. ${line(r.park.name)} · ${line(r.park.boss!.need)}`);
					const options = choices.map(({ r, act }) => truncateToWidth(`${act} · ${rows.indexOf(r) + 1}. ${line(r.park.name)} · ${r.park.boss!.card ?? line(r.park.boss!.need)}`, Math.max(1, (process.stdout.columns || 100) - 8)));
					const answer = await ctx.ui.select(full.join('\n'), [zh ? '先不回答' : 'Not now', ...options], opts);
					const pick = answer && choices[options.indexOf(answer)];
					if (!pick || ac.signal.aborted) break;
					const { r, i } = pick;
					if (i === 1) {
						if (!ready()) break;
						const date = await ctx.ui.input(zh ? '何時再問？留空則下一個工作日上午十點。' : 'Ask again when? Leave blank for 10:00 next working day.', 'YYYY-MM-DD HH:mm', opts);
						if (date === undefined) break;
						const at = Date.parse(date);
						deferBoss(dir, r, cfg.now(), at > cfg.now() ? at : undefined);
						if (date.trim() && !(at > cfg.now())) tell(zh ? '看不懂這個日期，改在下一個工作日上午十點再問。' : 'Invalid date; using the next working morning.', 'warning');
					} else if (r.park.boss!.card) {
						const c = await parkedCard(dir, ask, r);
						if (c && ready() && !ac.signal.aborted) await c.show(waitUi(pi, ctx), lang, tell, opts);
					} else {
						const extra = i === 0 && ready() ? await ctx.ui.input(zh ? '回覆或檔案路徑（可留空，請勿輸入密碼）' : 'Reply or file path (optional, no credentials)', undefined, opts) : '';
						if (extra === undefined) break;
						const words = `${acts[i]}${extra ? `: ${extra}` : ''}`;
						const body = `The boss's words through the command center at ${new Date(cfg.now()).toISOString()} for ${JSON.stringify(r.park.boss!.need)}: ${JSON.stringify(words)}. No new permission.`;
						if (!keepAnswer(dir, r, me(), body, cfg.now())) tell(`${r.park.name}: ${zh ? '分頁已醒來，請直接交給它' : 'Already awake; give this directly to the tab'}: ${words}`, 'warning');
					}
					remaining.delete(r);
				}
			} finally { stop(); off?.(); }
		})).catch(error => tell(String(error), 'warning')).finally(() => { open = undefined; });
	});
}
