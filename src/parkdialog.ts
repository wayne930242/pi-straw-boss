import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui';
import { asBoss } from './autoscope.ts';
import type { Here } from './heremark.ts';
import type { Ask } from './host.ts';
import { sending } from './commandmail.ts';
import type { Reach } from './reach.ts';
import { makeWay, terminalOnlyOpts } from './intercept.ts';
import { every } from './lanface.ts';
import { localeOf } from './locale.ts';
import { ROUND, deferBoss, keepAnswer, roundHours, roundsToday, waitingForBoss } from './parkboss.ts';
import { parkedCard } from './parkcard.ts';
import { commandRecord } from './seat.ts';
import { line } from './safetext.ts';
import type { Kit } from './state.ts';
import { QUIET_MS, watchDialog } from './waitask.ts';
import { waitUi, type WaitUi } from './waitcmd.ts';
import { HOUR } from './waitparking.ts';

/** A server wake is not the boss's input. Never hold up the holder's turn for this local dialog. */
export function parkedQuestions({ pi, s, guiDir: dir, me, cfg, tell }: Kit, here: Here, present: () => boolean, post: Reach['post'], ask?: Ask) {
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
			let touched = now, editing = false, typed = false, yielding = false, local = false;
			const left = Promise.withResolvers<void>();
			const release = makeWay(ctx.ui, ac.signal, () => { yielding = true; if (!editing) ac.abort(); return left.promise; });
			const activity = (on: boolean, draft = false) => { editing = on; touched = cfg.now(); typed = draft; };
			const off = ctx.ui.onTerminalInput?.(key => {
				touched = cfg.now();
				if (!editing || local) return; // The local editor reports its actual draft, including after arrows.
				if (matchesKey(key, 'escape') || matchesKey(key, 'enter')) typed = false;
				else if (key.startsWith('\x1b[200~') || /^[^\x00-\x1f\x7f]/.test(key)) typed = true;
			});
			const stop = watchDialog(cfg.face?.every ?? every, () => {
				if (!ready() || cfg.now() - touched >= (editing ? 5 : 1) * QUIET_MS || !editing && !refresh()) ac.abort();
			});
			const endInput = () => {
				if (typed) tell(zh ? '輸入框已關閉，剛才輸入的內容沒有送出。' : 'The input closed. Your draft was not sent.', 'warning');
				activity(false);
			};
			const base = waitUi(pi, ctx), ui: WaitUi = {
				select: (...args) => base.select(...args), confirm: (...args) => yielding ? Promise.resolve(false) : base.confirm(...args),
				input: async (...args) => { activity(true); try { const result = await base.input(...args); if (result !== undefined) typed = false; return result; } finally { endInput(); } },
			};
			const question = base.question;
			if (question) ui.question = async (q, o) => {
				if (yielding) return;
				local = true; activity(!!q.editing);
				try { return await question(q, { ...o, activity }); }
				finally { local = false; activity(false); } // card() prints unsent words once, including on abort.
			};
			try {
				while (!yielding && !ac.signal.aborted && free() && refresh()) {
					const choices = [...remaining].flatMap(r => (r.park.boss!.card ? [zh ? '查看卡片' : 'View card', acts[1]!] : acts).map((act, i) => ({ r, i, act })));
					const full = [...remaining].map(r => `${rows.indexOf(r) + 1}. ${line(r.park.name)} · ${line(r.park.boss!.need)}`);
					const options = choices.map(({ r, act }) => truncateToWidth(`${act} · ${rows.indexOf(r) + 1}. ${line(r.park.name)} · ${r.park.boss!.card ?? line(r.park.boss!.need)}`, Math.max(1, (process.stdout.columns || 100) - 8)));
					const answer = await ctx.ui.select(full.join('\n'), [zh ? '先不回答' : 'Not now', ...options], opts);
					const pick = answer && choices[options.indexOf(answer)];
					if (!pick || ac.signal.aborted) break;
					const { r, i } = pick;
					if (i === 1) {
						if (!ready()) break;
						const date = await ui.input(zh ? '何時再問？留空則下一個工作日上午十點。' : 'Ask again when? Leave blank for 10:00 next working day.', 'YYYY-MM-DD HH:mm', opts);
						if (date === undefined) break;
						const at = Date.parse(date);
						deferBoss(dir, r, cfg.now(), at > cfg.now() ? at : undefined);
						if (date.trim() && !(at > cfg.now())) tell(zh ? '看不懂這個日期，改在下一個工作日上午十點再問。' : 'Invalid date; using the next working morning.', 'warning');
					} else if (r.park.boss!.card) {
						const show = await parkedCard(dir, ask, r).catch(() => undefined);
						if (!ready() || ac.signal.aborted) break;
						if (!show) { tell(`${r.park.boss!.card}: ${zh ? '目前讀不到這張卡片。' : 'Cannot read this card right now.'}`, 'warning'); continue; }
						await show(ui, lang, tell, opts);
					} else {
						const extra = i === 0 && ready() ? await ui.input(zh ? '回覆或檔案路徑（可留空，請勿輸入密碼）' : 'Reply or file path (optional, no credentials)', undefined, opts) : '';
						if (extra === undefined) break;
						const words = `${acts[i]}${extra ? `: ${extra}` : ''}`;
						const body = `The boss's words through the command center at ${new Date(cfg.now()).toISOString()} for ${JSON.stringify(r.park.boss!.need)}: ${JSON.stringify(words)}. No new permission.`;
						if (!keepAnswer(dir, r, me(), body, cfg.now())) {
							const id = r.park.session, mark = sending(dir, me(), { id, name: r.park.name }, body, cfg.now());
							const sent = await post(id, body, 'call_peer', 'command-out', false, undefined, undefined, { dlv: mark.dlv }).catch(() => undefined);
							if (sent?.status === 'sent') mark.sent();
							else tell(`${r.park.name}: ${zh ? '未能確認送達' : 'Delivery not confirmed'}: ${words}`, 'warning');
						}
					}
					remaining.delete(r);
				}
			} finally { release(); left.resolve(); stop(); off?.(); }
		})).catch(error => tell(String(error), 'warning')).finally(() => { open = undefined; });
	});
}
