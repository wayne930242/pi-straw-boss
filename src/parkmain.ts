import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getKeybindings } from '@earendil-works/pi-tui';
import type { AfterAnswer } from './pool/wrapflow.ts';
import { checkObligations } from './pool/wrapobligations.ts';
import { leadSessions } from './lead.ts';
import { changePark, dropWrapped, parkRole, parkedRoles, wakeParked } from './roles.ts';
import { fileRefusal, noteMissed, sessionHeader, sessionsDir } from './revive.ts';
import { waitsInQueue } from './queued.ts';
import { towerRunsEnabled } from './server/towerruns.ts';
import { panes, report } from './herdr.ts';
import { holdsOpen } from './sbcore/view.ts';
import { poolAtWrap } from './pool/wrap.ts';
import { cleanLabel } from './eventmarks.ts';
import { ENTRY, type Kit } from './state.ts';
import type { Probe } from './stillruns.ts';
import type { WrapDeps } from './wrapup.ts';
import { ledgerOfBranch } from './todo/replay.ts';
import { commandOwner } from './seat.ts';
import { BOSS, type BossWait, bossInput, closeReason, conversation, deadline, delegation, exceptionalEnd, HOUR, INPUT_END, mustStayForBoss, parkRequest, reminder, returnedAt, waiting, waitName } from './waitparking.ts';
import { loopWaits } from './parkloops.ts';
import { fieldsOf } from './header.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { capDir, readCaps } from './capacity.ts';
import { unclearRefusal } from './pool/waitnames.ts';

/** After a refusal sb asks Herdr, the broker and the server again this much later, not at each look. */
export const RETRY_MS = 10 * 60_000;

const OWN_WAKE = 'pi-loop-monitor'; // the custom type of what this session's own monitors and loops send
/** Who a message is from, in the reason for a cancelled request. */
function senderOf(message: { role: string; customType?: string; details?: unknown }) {
	if (bossInput(message.role === 'custom' ? { ...message, type: 'custom_message' } : { type: 'message', message })) return 'a message from the boss';
	if (message.customType !== 'intercom_message') return `a ${cleanLabel(message.customType ?? message.role, 60)} message`;
	const from = (message.details as { from?: { name?: unknown; id?: unknown } } | undefined)?.from;
	return `a message from ${cleanLabel(String(from?.name ?? from?.id ?? '')) || 'another session'}`;
}

/** Manual compaction aborts a running turn. Start it only after settle, outside the event callback. */
function small(c: ExtensionContext) {
	return new Promise<void>(done => {
		try {
			if ((c.getContextUsage?.()?.tokens ?? 0) <= 100000) return done();
			c.compact({ onComplete: () => done(), onError: () => done() });
		} catch { done(); }
	});
}

export function parkMain(kit: Kit, d: WrapDeps, probe: Probe, name: () => string, refused: (error: unknown) => void) {
	const { s, pi, role, cfg, guiDir, me } = kit;
	let idleSince = cfg.now(), lastBoss = -Infinity, seen = -1, liveFrom = -1, retryAt = -Infinity, held: string | undefined;
	let off: (() => void) | undefined, commands = 0, bash: { command: string; from: number } | undefined;
	const wrote = () => { lastBoss = cfg.now(); };
	// Pi records completed shell commands but not slash commands. Keep only the time, never the command line.
	const slash = () => {
		wrote();
		if (role() === 'main' && s.saved.commandAt !== lastBoss) pi.appendEntry(ENTRY, { commandAt: (s.saved.commandAt = lastBoss) });
	};
	const command = () => {
		slash(); commands++;
		let running = true;
		return () => { if (running) { commands--; running = false; } };
	};
	const read = () => {
		const latest = conversation(s.branch());
		lastBoss = Math.max(lastBoss, latest.commandAt ?? -Infinity, s.saved.commandAt ?? -Infinity);
		if (latest.index !== seen) {
			seen = latest.index;
			if (seen >= 0) lastBoss = Math.max(lastBoss, latest.at ?? cfg.now());
		}
		if (liveFrom >= 0 && latest.reply >= liveFrom) liveFrom = -1;
		return (latest.answered || s.interrupt?.settled === true && s.interrupt.index === latest.index) && liveFrom < 0;
	};
	const spoke = () => { wrote(); liveFrom = s.branch().length; s.interrupt = undefined; };
	pi.on('session_start', (_, c) => {
		s.turnFrom = undefined; s.interrupt = undefined;
		idleSince = cfg.now(); lastBoss = retryAt = -Infinity; seen = liveFrom = -1; held = undefined; read();
		// This handler runs before session.ts restores s.saved. Recover from pi's branch, never replay approval.
		const last = c.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === ENTRY && (e.data as { pendingClose?: unknown })?.pendingClose !== undefined);
		const lost = last?.type === 'custom' && (last.data as typeof s.saved).pendingClose;
		if (lost && lost.session === c.sessionManager.getSessionId()) {
			mark(null);
			notify(lost.kind, 'The session restarted before closing. Check its last action before retrying.');
		}
		off?.();
		if (c.mode === 'tui') off = c.ui.onTerminalInput?.(key => {
			if (!getKeybindings().matches(key, 'tui.input.submit')) return;
			const line = c.ui.getEditorText()?.trimStart();
			if (line?.startsWith('/') && !/^\/boss(?:\s|$)/.test(line)) slash();
		});
	});
	pi.on('session_shutdown', () => {
		off?.(); off = undefined; bash = undefined;
		if (pending && s.closing?.quitRequested) mark(null);
		pending = undefined; generation++;
	});
	// Pi writes an entry when a command ends, and none when its folder is gone: that one never started.
	pi.on('user_bash', e => { wrote(); if (!e.cwd || existsSync(e.cwd)) bash = { command: e.command, from: s.branch().length }; cancel(undefined, cancelledBy('a command the boss ran')); });
	const barrier = (automatic: boolean) => {
		if (bash) {
			const done = (s.branch().slice(bash.from) as { message?: { role?: string; command?: string; timestamp?: number } }[]).find(e => e.message?.role === 'bashExecution' && e.message.command === bash?.command);
			if (!done) return 'command';
			lastBoss = Math.max(lastBoss, done.message?.timestamp ?? cfg.now()); bash = undefined;
		}
		if (commands) return 'command';
		const answered = read(), now = cfg.now();
		return closeReason({ automatic, idle: now - idleSince, since: now - lastBoss, answered });
	};
	const requireReply = (automatic = false) => {
		const reason = barrier(automatic);
		if (reason === 'command') throw new Error('Stay open: a command is running');
		if (reason) throw new Error(reason === 'unanswered' ? 'Stay open: unanswered message from the boss' : 'Stay open: the tab or the boss was active recently');
	};
	const loops = () => loopWaits(d.loopsDir, me(), cfg.now());
	const list = (input?: unknown) => waiting(ledgerOfBranch(s.branch())?.tasks ?? [], cfg.now(), typeof (input as { watch?: { command?: unknown } })?.watch?.command === 'string', delegation(input, cfg.now()), loops());
	const eligible = () => role() === 'main' && !s.isTower && !s.isTrain && !s.lead && !s.command?.held() && !s.remoteOrigin && !d.remote() && !s.openedBy?.startsWith('link:') && d.duty() === 'coordinator' && !leadSessions(guiDir).has(me());
	const bossReason = async ({ strict = false, automatic = false, boss }: { strict?: boolean; automatic?: boolean; boss?: BossWait } = {}) => {
		const questions = await d.questions?.().catch(() => undefined);
		if (strict && d.questions && !questions) return 'cannot check for open boss questions';
		return mustStayForBoss({ questions: questions ?? [], branch: s.branch(), explicit: !automatic, draft: strict && s.hasUI ? s.ui?.getEditorText?.() : undefined }, boss);
	};
	/** What the server says against leaving: a link that cannot wake this session, or a wait with a teammate's device that would be dropped without it. */
	const vouched = async (links: readonly string[], boss?: BossWait) => {
		const facts = await d.ask?.({ cmd: 'park-links', sessions: [me()], links }, { start: 'never' });
		if (boss && facts?.bossWait !== true) throw new Error('Stay open: the server cannot monitor a boss wait');
		if (!facts?.ok || facts.refusal) throw new Error(`Stay open: ${facts?.refusal ?? facts?.error ?? 'the server cannot verify the open links and waits'}`);
	};
	const checkBoss = async (options?: Parameters<typeof bossReason>[0]) => {
		const reason = await bossReason(options);
		if (reason) throw new Error(`Stay open: ${reason}`);
	};
	/** `alone`: sb parks this tab without the model (byItself), so only what held it back is worth a word; false when nothing did. */
	const hint = async (c: ExtensionContext, alone: boolean) => {
		if (!eligible() || !towerRunsEnabled(guiDir)) return;
		const waits = list(), text = waits.keep.length ? reminder({ ...waits, refusal: await unclearRefusal(waits, guiDir, me(), cfg.now()) }, cfg.now()) : reminder(waits, cfg.now());
		const route = commandOwner(guiDir, cfg.now(), true) ? ` Only for a wait on the boss: boss_wrap {park:{until:"${deadline(waits, cfg.now())}",why:"what to watch",boss:{need:"what he should give in his language, including any outstanding question verbatim",todo:the waiting todo number,card:the open card id,askAt:first ISO time}}}. Omit absent fields; never leave another question behind.` : '';
		if (!waits.open.length && route && /^waiting for the boss on W\d+$/.test(await bossReason() ?? '')) return `sb: idle with one open card.${route}`;
		if (!text || waits.refusal) return text && text + route;
		const stay = (why: string) => `${why}. Stay open; do not ask again.${route}`;
		if (alone) return held !== undefined && stay(held);
		try { await check(c, { until: deadline(waits, cfg.now()), why: 'wait' }); return text + route; }
		catch (e) { return stay((e as Error).message); }
	};
	interface Request {
		state: 'asked' | 'settled' | 'closing'; /** Moves on when a turn settles or another starts: a try to close from before then stops. */ round: number; file?: string; session: string; from?: number; automatic: boolean;
		input?: unknown; closingAt?: number; wrap?: Parameters<AfterAnswer['accept']>[0];
	}
	let pending: Request | undefined;
	let generation = 0;
	const kind = (): 'wrap' | 'pause' => pending?.wrap ? 'wrap' : 'pause';
	const mark = (value: typeof s.saved.pendingClose) => {
		s.saved.pendingClose = value;
		pi.appendEntry(ENTRY, { pendingClose: value });
	};
	/** A turn that nobody new asked for started: the request stands and is tried again when it settles, on that turn's answer. */
	const stand = (p: Request) => { p.state = 'asked'; p.round++; p.from = s.branch().length; };
	const cancelledBy = (who: string) => `${who} cancelled the request. This session stays open.`;
	const accept = (request: Omit<Request, 'state' | 'round'>) => {
		const p: Request = pending = { ...request, state: 'asked', round: 0 };
		mark({ session: p.session, kind: kind() });
	};
	const notify = (what: 'wrap' | 'pause', reason: string, automatic = false) => {
		const content = `Not ${what === 'wrap' ? 'wrapped' : 'parked'}: ${reason}`;
		if (automatic) refused(new Error(reason));
		else kit.tell(content, 'warning');
		pi.sendMessage({ customType: 'straw-boss-close-refused', content, display: false }, { triggerTurn: false });
	};
	const cancel = (late: string | undefined, reason: string | false, from = 'input during shutdown') => {
		// pi drains input between shutdown() and session_shutdown. Once asked to quit it cannot stay open.
		if (s.closing?.quitRequested) {
			if (pending?.file && s.closing.parking) {
				if (late) noteMissed(guiDir, pending.file, cfg.now(), from, late);
				wakeParked(guiDir, pending.session, 'A message arrived while this pane was closing.');
				return true;
			}
			// A tab that wraps by itself had nobody agree to lose a word: it is opened again (session.ts `session_shutdown`). A message pi has started is in its transcript already.
			if (s.closing.own && s.file) {
				if (late) noteMissed(guiDir, s.file, cfg.now(), from, late, undefined, true);
				s.closing.late = true;
				return true;
			}
			return;
		}
		generation++;
		const p = pending;
		if (p?.file && p.closingAt !== undefined) changePark(guiDir, p.file, p.closingAt, () => undefined);
		pending = undefined;
		if (p) mark(null);
		if (s.closing?.wrapSession || s.closing?.parking) {
			s.closing = undefined;
			if (s.at?.paneId) void report(cfg.run, 'pane', s.at.paneId, { sb_closing: null }).catch(() => {});
			if (s.saved.wrapped) dropWrapped(kit);
		}
		if (p && reason) notify(p.wrap ? 'wrap' : 'pause', reason, p.automatic);
	};
	const beforeQuit = (automatic: boolean) => () => {
		try {
			requireReply(automatic);
			if (s.ui?.getEditorText?.()?.trim()) throw new Error('Stay open: unsent draft');
			return true;
		}
		catch (error) {
			const message = (error as Error).message;
			if (pending) cancel(undefined, message);
			else if (automatic) refused(error);
			else kit.tell(message, 'warning');
			return false;
		}
	};
	async function check(c: ExtensionContext, input: unknown, automatic = false) {
		if (!eligible() || s.saved.successor || s.saved.wrapped || s.stopped || s.closing || s.handing || s.rotating) throw new Error('Only a local coordinator main that is neither the lead nor the command center can park');
		const file = s.file, session = me(), epoch = generation, cwd = c.cwd ?? cfg.cwd();
		const asked = list(input);
		if (asked.keep.length) throw new Error(await unclearRefusal(asked, guiDir, session, cfg.now()));
		const { boss } = parkRequest(input, asked, cfg.now(), cwd, session, name());
		const requireSeat = () => { if (boss && !commandOwner(guiDir, cfg.now(), true)) throw new Error('Stay open: no command center holds the seat'); };
		requireSeat();
		if (!towerRunsEnabled(guiDir)) throw new Error('Stay open: tower runs are off; this server cannot wake you');
		const { all, ps, sessions } = await d.reach.read();
		const workspace = all.find(w => w.workspace_id === s.at.workspaceId);
		if (!workspace) throw new Error('Stay open: the workspace is missing');
		if (!workspace.tokens?.tower || !sessions.some(x => x.id === workspace.tokens?.tower)) throw new Error('Stay open: no live tower serves this workspace');
		if (!holdsOpen(cfg.run.herdr ? await panes(cfg.run.herdr, s.at.workspaceId) : ps, s.at.workspaceId, s.at.paneId)) throw new Error('Stay open: closing the last pane would close this workspace');
		const problem = file && fileRefusal(file, { root: sessionsDir(cfg.env), checkout: workspace.worktree?.checkout_path });
		if (!file || problem || sessionHeader(file)?.id !== session || sessionHeader(file)?.cwd !== cwd) throw new Error(`Cannot reopen this session: ${problem ?? 'session id or folder differs'}`);
		const [facts] = await Promise.all([probe.gather(), checkBoss({ strict: true, automatic, boss })]);
		const { stays } = loops(), why = [...probe.parking(facts), ...(stays ? [stays] : [])];
		if (why.length) throw new Error(`Stay open: ${why.join('; ')}; monitors and event loops do not come back`);
		checkObligations(kit, session, true); // keep claims, but never abandon a handoff, offer, child or reply
		poolAtWrap(guiDir, session, file, s.branch(), cfg.now(), 'park');
		if (c.hasPendingMessages()) throw new Error('Stay open: queued message');
		if (waitsInQueue(guiDir, session, file, cfg.now())) throw new Error('Stay open: you hold a place in a resource line or launch queue');
		const park = parkRequest(input, list(input), cfg.now(), cwd, session, name());
		await vouched(park.links, boss);
		requireSeat();
		if (epoch !== generation || session !== me() || s.file !== file || !eligible() || s.stopped || s.closing) throw new Error('The session changed while parking');
		const waits = readCaps(capDir(join(guiDir, 'board')), cfg.now(), true).find(x => x.session === session)?.waits;
		return { file, session, park: { ...park, ...(waits && { waits }), ...(automatic && { auto: true as const }) } };
	}
	// Ask for approval in the tool turn. Keep the approved operation, not a second request that would ask twice.
	function afterAnswer(c: ExtensionContext): AfterAnswer | undefined {
		if (c.isIdle()) return;
		const epoch = generation, session = me(), file = s.file;
		const check = () => {
			if (epoch !== generation || c.hasPendingMessages()) throw new Error('New input while asking to wrap; nothing closed');
			if (pending?.state === 'closing') requireReply();
		};
		return { check, async accept(wrap) {
			check();
			accept({ file, session, automatic: false, from: s.branch().length, wrap });
			return { content: [{ type: 'text', text: 'Wrap accepted. This pane closes after your normal final answer. New input or a failed turn cancels it; a wake of your own monitors or loops does not.' }], details: { pending: true } };
		} };
	}
	/** The answer to a second call while the same request is pending: the first one holds, with its terms. */
	const standing = () => `This ${kind()} is already accepted and stands as first requested. The pane closes after your normal final answer: do not call again. Only to withdraw it or change its terms: boss_wrap {park:false}.`;
	async function request(c: ExtensionContext, input: unknown, automatic = false) {
		if (input === false) {
			if (s.closing?.quitRequested) throw new Error('Too late to cancel: pi is already quitting');
			if (!pending && !s.closing?.wrapSession) throw new Error('No parking or wrap to cancel');
			cancel(undefined, false); return 'Cancelled. This session stays open.';
		}
		if (pending && !pending.wrap && !pending.automatic) return standing();
		if (pending) throw new Error(`Cancel the pending ${kind()} with park:false before parking`);
		// A tool call in the current turn can only queue a request: its final answer is not written yet.
		// No park record or close can start until that turn settles and the answer passes the gate.
		if (automatic || c.isIdle()) requireReply(automatic);
		const { file, session } = await check(c, input, automatic);
		if (automatic || c.isIdle()) requireReply(automatic);
		accept({ input, file, session, automatic, from: c.isIdle() ? undefined : s.branch().length });
		return 'Parking accepted. This pane closes after your normal final answer. New input, a failed turn or boss_wrap {park:false} cancels before close. No pool post or ticket.';
	}
	pi.on('input', e => {
		if (e.source === 'interactive' || e.source === 'rpc') spoke();
		// Only what was typed here carries his name: not an extension's or a program's line, nor one another agent stamped.
		const who = e.source === 'extension' ? 'a line from an extension' : fieldsOf(e.text) ? `a message from ${cleanLabel(fieldsOf(e.text)?.from) || 'another session'}` : 'a message from the boss';
		if (cancel(e.text, cancelledBy(who), e.source === 'interactive' && !fieldsOf(e.text) ? BOSS : undefined)) return { action: 'handled' };
	});
	pi.on('message_start', ({ message }) => {
		if (bossInput(message.role === 'custom' ? { ...message, type: 'custom_message' } : { type: 'message', message })) spoke();
		if (!pending && !s.closing?.wrapSession || message.role !== 'user' && message.role !== 'custom') return;
		// Its own monitors' wakes, often hours old, and the role update that can follow one ask for nothing new; what their turn starts is checked at the close. A pause nobody asked for tries again by itself.
		if (pending && pending.state !== 'closing' && !pending.automatic && message.role === 'custom' && (message.customType === OWN_WAKE || message.customType === ENTRY)) return stand(pending);
		// Unlike input intercepted above, pi stores a started message in this very transcript. Wake without a second copy.
		cancel(undefined, cancelledBy(senderOf(message)));
	});
	pi.on('agent_start', () => {
		// pi also emits agent_start on a retry. Only input cancels an approval still waiting for the answer.
		retryAt = -Infinity; held = undefined;
		if (s.turnFrom === undefined) {
			s.turnFrom = s.branch().length; s.interrupt = undefined;
		}
		if (pending?.state === 'settled') stand(pending); // the message that follows says who started this turn
		else if (pending?.state !== 'asked' && (pending || s.closing?.wrapSession)) cancel(undefined, cancelledBy('a new turn'));
	});
	pi.on('tool_result', e => {
		if (bossInput({ type: 'message', message: { ...e, role: 'toolResult' } })) { spoke(); cancel(undefined, cancelledBy("the boss's answer")); }
		if (e.toolName !== 'intercom') return;
		const details = e.details as { delivery?: string; reason?: string; recipientLabel?: string } | undefined;
		const input = e.input as { to?: unknown; action?: string; noWake?: boolean; message?: unknown; attachments?: unknown[] };
		const to = input?.to ?? details?.recipientLabel;
		if (typeof to !== 'string' || to.includes('@') || input?.noWake || details?.delivery !== 'queued' && details?.reason !== 'Session not found') return;
		const rows = parkedRoles(guiDir).filter(r => r.park.session === to || r.park.name === to || to.length >= 8 && r.park.session.startsWith(to));
		if (rows.length !== 1) return;
		const owner = rows[0]!;
		if (details.delivery === 'queued') { wakeParked(guiDir, owner.park.session, 'A local intercom message is waiting in the broker mailbox.'); return; }
		if (input.action !== 'send' || typeof input.message !== 'string') return;
		noteMissed(guiDir, owner.file, cfg.now(), me(), input.message);
		wakeParked(guiDir, owner.park.session, 'A local intercom message is waiting in sb.');
		return { content: [{ type: 'text', text: `sb kept the text for ${owner.park.session} and requested a wake.${input.attachments?.length ? ' The broker did not accept the attachments; send those again when it is online.' : ''}` }] };
	});
	const settle = (c: ExtensionContext, aborted = false) => {
		const p = pending; if (p?.state !== 'asked') return;
		p.state = 'settled';
		const round = ++p.round, gone = () => p !== pending || round !== p.round;
		/** pi says that something is queued or runs, not what: the request waits, and the message that starts decides (message_start). */
		const waits = () => {
			if (p.automatic || p.state !== 'settled' || c.isIdle() && !c.hasPendingMessages()) return false;
			p.state = 'asked';
			return true;
		};
		setImmediate(async () => {
			if (gone()) return;
			if (aborted || (p.from !== undefined && !normalStop(s.branch().slice(p.from)))) return void cancel(undefined, 'The turn ended without a normal answer. The request was cancelled.');
			try {
				if (p.file !== s.file || p.session !== me()) throw new Error('The session changed');
				if (waits()) return;
				if (!c.isIdle() || c.hasPendingMessages()) throw new Error('New work or a queued message');
				requireReply(p.automatic);
				if (p.wrap) {
					await checkBoss();
					if (gone() || waits()) return;
					if (s.ui?.getEditorText?.()?.trim()) throw new Error('Stay open: unsent draft');
					p.state = 'closing';
					const result = await p.wrap();
					if (!(result.details as { wrapped?: boolean }).wrapped) throw new Error(result.content[0]?.text ?? 'Wrap refused');
					return;
				}
				if (!p.automatic) await small(c); // a pause nobody asked for spends no model call
				if (gone()) return;
				const { file, session, park } = await check(c, p.input, p.automatic);
				if (gone() || waits()) return;
				if (file !== p.file || session !== p.session || !c.isIdle() || !s.at.paneId) throw new Error('The session is no longer idle');
				requireReply(p.automatic);
				p.state = 'closing';
				parkRole(guiDir, file, s.at.paneId, p.closingAt = cfg.now(), park);
				const refused = d.closeSelf(false, 'park', beforeQuit(p.automatic)); if (refused) throw new Error(refused);
			} catch (e) {
				if (gone() || waits()) return;
				cancel(undefined, (e as Error).message);
			}
		});
	};
	pi.on('agent_settled', (e, c) => {
		const interrupted = s.interrupt && e.aborted && conversation(s.branch()).index === s.interrupt.index;
		if (s.turnFrom !== undefined) {
			const end = exceptionalEnd(s.branch(), s.turnFrom, !!e.aborted);
			if (end) pi.appendEntry(INPUT_END, end);
		}
		if (interrupted) {
			s.interrupt = { index: conversation(s.branch()).index, settled: true }; liveFrom = -1;
		}
		s.turnFrom = undefined;
		idleSince = cfg.now(); read(); settle(c, e.aborted);
	});
	/** One pause an hour: a session that came back stays open that long, so a loop, a message or a wake that changed nothing cannot close and reopen it in turns. */
	const justBack = () => cfg.now() - (returnedAt(s.branch()) ?? -Infinity) < HOUR;
	/** Every open todo waits on something sb can check: pause without a turn of the model. A refusal says nothing here; the idle reminder names what holds the tab. */
	async function byItself(c: ExtensionContext) {
		if (pending?.state === 'asked' && c.isIdle() && !c.hasPendingMessages()) { settle(c); return true; } // what held an accepted request ended without a turn
		if (cfg.now() < retryAt || pending || !eligible() || barrier(true)) return false;
		const waits = list();
		if (!waits.open.length || waits.refusal || justBack()) return false;
		retryAt = cfg.now() + RETRY_MS; held = undefined;
		try { await request(c, { until: deadline(waits, cfg.now()), why: waitName(waits) }, true); }
		catch (e) { held = (e as Error).message; return false; }
		retryAt = cfg.now() + HOUR; // accepted: a cancellation after this is told in the tab, so not every ten minutes
		settle(c);
		return true;
	}
	async function afterReceipt(c: ExtensionContext) {
		const waits = list();
		if (!waits.open.length) return 'done';
		if (waits.refusal || !c.isIdle() || pending || justBack()) return 'busy';
		await request(c, { until: deadline(waits, cfg.now()), why: 'The train owns the car; only independent waits remain.' }, true);
		settle(c);
		return 'parking';
	}
	const holdsHint = () => mustStayForBoss({ questions: [], branch: s.branch() });
	return { eligible, hint, holdsHint, request, checkBoss, vouched, afterReceipt, afterAnswer, command, barrier, requireReply, beforeQuit, byItself, requested: () => pending && kind(), standing, generation: () => generation };
}

function normalStop(entries: readonly unknown[]) {
	for (let i = entries.length - 1; i >= 0; i--) {
		const m = (entries[i] as { message?: { role?: string; stopReason?: string } }).message;
		if (m?.role === 'assistant') return m.stopReason === 'stop';
	}
	return false;
}
