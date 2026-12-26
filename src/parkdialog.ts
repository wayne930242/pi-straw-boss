import { asBoss } from './autoscope.ts';
import type { Here } from './heremark.ts';
import { terminalOnlyOpts } from './intercept.ts';
import { localeOf } from './locale.ts';
import { ROUND, deferBoss, keepAnswer, roundsToday, waitingForBoss } from './parkboss.ts';
import { commandRecord } from './seat.ts';
import { line } from './safetext.ts';
import type { Kit } from './state.ts';

/** A server wake is not the boss's input. Only the named holder opens this local dialog, and never on a teammate's turn. */
export function parkedQuestions({ pi, s, guiDir: dir, me, cfg, tell }: Kit, here: Here, present: () => boolean) {
	let open = false;
	pi.on('message_start', async ({ message }, ctx) => {
		if (open || message.role !== 'custom' || message.customType !== 'intercom_message' || !ctx.hasUI) return;
		const m = message.details as { message?: { content?: { text?: string } }; bodyText?: string } | undefined;
		const text = m?.message?.content?.text ?? m?.bodyText;
		if (typeof text !== 'string' || !text.startsWith(ROUND)) return;
		const key = text.slice(ROUND.length), ready = () => s.command?.held() && present() && !s.autoOn() && !s.remoteOrigin && !s.closing && !s.stopped;
		if (!key || !ready()) return;
		const zh = localeOf(cfg.env, dir) === 'zh-TW', opts = terminalOnlyOpts();
		const acts = zh ? ['好了', '還沒', '不用了'] : ['Done', 'Not yet', 'Drop it'];
		open = true;
		try { await asBoss(() => here(async () => {
			const now = cfg.now(), rounds = roundsToday(dir, now), seat = commandRecord(dir);
			const rows = waitingForBoss(dir).filter(r => r.park.boss!.next <= now && now < r.park.until);
			if (!ready() || rounds.length >= 2 || !rows.some(r => r.park.boss!.round === key && r.park.boss!.owner === me())) return;
			seat.write({ ...seat.read(), rounds: [...rounds, now] });
			// An escape, crash or handover cannot immediately repeat this question.
			for (const row of rows) deferBoss(dir, row, now);
			while (rows.length && ready()) {
				const options = rows.flatMap(({ park: p }, i) => acts.map(a => `${i + 1}. ${line(p.name)} · ${p.boss!.card ?? ''} ${line(p.boss!.need)} — ${a}`));
				const answer = await ctx.ui.select(zh ? '這些分頁需要你提供的東西，好了嗎？' : 'Are these ready for the waiting tabs?', options, opts);
				const index = answer === undefined ? -1 : options.indexOf(answer);
				if (index < 0) break;
				const r = rows.splice(Math.floor(index / 3), 1)[0]!, act = index % 3;
				if (act === 1) {
					if (!ready()) break;
					const date = await ctx.ui.input(zh ? '何時再問？留空則下一個工作日上午十點。' : 'Ask again when? Leave blank for 10:00 next working day.', 'YYYY-MM-DD HH:mm', opts);
					const at = Date.parse(date ?? '');
					if (at > cfg.now()) deferBoss(dir, r, cfg.now(), at);
					else if (date?.trim()) tell(zh ? '看不懂這個日期，改在下一個工作日上午十點再問。' : 'Invalid date; using the next working morning.', 'warning');
					continue;
				}
				const extra = act === 0 && ready() ? await ctx.ui.input(zh ? '回覆或檔案路徑（可留空，請勿輸入密碼）' : 'Reply or file path (optional, no credentials)', undefined, opts) : '';
				const words = `${acts[act]}${extra ? `: ${extra}` : ''}`;
				const body = `The boss's words through the command center at ${new Date(cfg.now()).toISOString()} for ${JSON.stringify(r.park.boss!.need)}: ${JSON.stringify(words)}. No new permission.`;
				if (!keepAnswer(dir, r, me(), body, cfg.now())) tell(`${r.park.name}: ${zh ? '分頁已醒來，請直接交給它' : 'Already waking; give this directly to the tab'}: ${words}`, 'warning');
			}
		})); } catch (error) { tell(String(error), 'warning'); } finally { open = false; }
	});
}
