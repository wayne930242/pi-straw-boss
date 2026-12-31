import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { getKeybindings } from '@earendil-works/pi-tui';
import type { AfterAnswer } from './pool/wrapflow.ts';
import { checkObligations } from './pool/wrapobligations.ts';
import { leadSessions } from './lead.ts';
import { changePark, dropWrapped, parkRole, parkedRoles, recordWrapped, wakeParked } from './roles.ts';
import { fileRefusal, noteMissed, sessionHeader, sessionsDir } from './revive.ts';
import { parkQueue } from './queued.ts';
import { towerRunsEnabled } from './server/towerruns.ts';
import { panes, report } from './herdr.ts';
import { holdsOpen } from './sbcore/view.ts';
import { poolAtWrap } from './pool/wrap.ts';
import { cleanLabel } from './eventmarks.ts';
import { ENTRY, type Kit } from './state.ts';
import { closeLine } from './closeline.ts';
import { runningChildren } from './fork.ts';
import type { Probe } from './stillruns.ts';
import type { WrapDeps } from './wrapup.ts';
import { ledgerOfBranch } from './todo/replay.ts';
import { commandOwner } from './seat.ts';
import { localTime } from './parkboard.ts';
import { parkedMail } from './parkmail.ts';
import { BOSS, type BossWait, type Parked, bossInput, closeReason, conversation, deadline, delegation, exceptionalEnd, HOUR, INPUT_END, mustStayForBoss, parkRequest, reminder, returnedAt, waiting } from './waitparking.ts';
import { loopWaits } from './parkloops.ts';
import { fieldsOf } from './header.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { capDir, readCaps } from './capacity.ts';
import { unclearRefusal } from './pool/waitnames.ts';
import { OWN_WAKES } from './owncards.ts';

/** After a refusal sb asks Herdr, the broker and the server again this much later, not at each look. */
export const RETRY_MS = 10 * 60_000;
/** A close that was asked for waits this long for a draft nobody touches; his answer stays on the screen this long before the tab goes. */
export const DRAFT_MS = 30 * 60_000, READ_MS = 60_000;
/** Tells the model, in the turn his message starts, that the close it asked for still stands. */
const STANDS = 'straw-boss-close-stands';

/** Marks the key of a reminder about a wait nobody can follow. */
const UNCLEAR = 'unclear:';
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
	let idleSince = cfg.now(), lastBoss = -Infinity, seen = -1, liveFrom = -1, retryAt = -Infinity, held: string | undefined, offered: string | undefined, told: string | undefined, quiet: { state: string; until: number } | undefined;
	const line = closeLine(kit);
	let ctx: ExtensionContext | undefined, off: (() => void) | undefined, commands = 0, bash: { command: string; from: number; since: number } | undefined;
	const wrote = () => { lastBoss = cfg.now(); told = quiet = undefined; };
	// Pi records completed shell commands but not slash commands. Keep only the time, never the command line.
	const slash = () => {
		wrote();
		if (role() === 'main' && s.saved.commandAt !== lastBoss) pi.appendEntry(ENTRY, { commandAt: (s.saved.commandAt = lastBoss) });
	};
	const command = () => {
		slash(); commands++; ran();
		let running = true;
		return () => { if (running) { commands--; running = false; ran(); } };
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
	const draft = () => { try { return s.hasUI ? s.ui?.getEditorText?.()?.trim() || undefined : undefined; } catch { return undefined; } };
	pi.on('session_start', (_, c) => {
		ctx = c;
		s.turnFrom = undefined; s.interrupt = undefined;
		idleSince = cfg.now(); lastBoss = retryAt = -Infinity; seen = liveFrom = -1; held = told = quiet = undefined; read();
		// This handler runs before session.ts restores s.saved. Recover from pi's branch, never replay approval.
		const last = c.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === ENTRY && (e.data as { pendingClose?: unknown })?.pendingClose !== undefined);
		const lost = last?.type === 'custom' && (last.data as typeof s.saved).pendingClose;
		if (lost && lost.session === c.sessionManager.getSessionId()) {
			mark(null);
			notify(lost.kind, 'The session restarted before closing. Check its last action before retrying.');
		}
		off?.();
		if (c.mode === 'tui') off = c.ui.onTerminalInput?.(key => {
			if (pending) setImmediate(typed); // the editor takes the key after this
			if (pending?.ran !== undefined && cfg.now() < pending.ran) pending.ran = cfg.now() + READ_MS; // he works in the picker his command opened
			if (!getKeybindings().matches(key, 'tui.input.submit')) return;
			const line = c.ui.getEditorText()?.trimStart();
			if (line && /^[/!]/.test(line)) ran();
			if (line?.startsWith('/') && !/^\/boss(?:\s|$)/.test(line)) slash();
		});
	});
	pi.on('session_shutdown', () => {
		off?.(); off = undefined; bash = undefined; ctx = undefined;
		if (pending && s.closing?.quitRequested) mark(null);
		else line.clear();
		pending = undefined; generation++;
	});
	// Pi writes an entry when a command ends, and none when its folder is gone: that one never started.
	pi.on('user_bash', e => { wrote(); if (!e.cwd || existsSync(e.cwd)) bash = { command: e.command, from: s.branch().length, since: cfg.now() }; if (asked()) ran(); else cancel(undefined, cancelledBy('a command the boss ran')); });
	const barrier = (automatic: boolean) => {
		if (bash) {
			const done = (s.branch().slice(bash.from) as { message?: { role?: string; command?: string; timestamp?: number } }[]).find(e => e.message?.role === 'bashExecution' && e.message.command === bash?.command);
			if (!done) return 'command';
			const at = done.message?.timestamp ?? cfg.now();
			lastBoss = Math.max(lastBoss, at); bash = undefined; ran(at);
		}
		if (commands) return 'command';
		const answered = read(), now = cfg.now();
		return closeReason({ automatic, idle: now - idleSince, since: now - lastBoss, answered });
	};
	const requireReply = (automatic = false) => {
		const reason = barrier(automatic);
		if (reason === 'command' && asked()) return; // a close that was asked for waits for it (`holds`, `beforeQuit`)
		if (reason === 'command') throw new Error('Stay open: a command is running');
		if (reason) throw new Error(reason === 'unanswered' ? 'Stay open: unanswered message from the boss' : 'Stay open: the tab or the boss was active recently');
	};
	// `self`: at session_shutdown pi-intercom has taken its id back, so `me()` is empty and the caller names the session.
	const loops = (self = me()) => loopWaits(d.loopsDir, self, cfg.now());
	const queue = (self = me()) => parkQueue(guiDir, self, s.file, cfg.now(), false, () => ledgerOfBranch(s.branch()));
	const list = (input?: unknown, self = me(), q?: ReturnType<typeof queue>) => waiting(ledgerOfBranch(s.branch())?.tasks ?? [], cfg.now(), typeof (input as { watch?: { command?: unknown } })?.watch?.command === 'string', delegation(input, cfg.now()), loops(self), q);
	const requireQueue = (self: string) => {
		const q = queue(self);
		if (q.changing) throw new Error(`Stay open: could not confirm your place on ${q.changing} after publishing the park`);
		if (q.busy) throw new Error('Stay open: a command, offer, launch grant, child or place that is next in line needs this session');
		return q;
	};
	const eligible = (self = me()) => role() === 'main' && !s.isTower && !s.isTrain && !s.lead && !s.command?.held() && !s.remoteOrigin && !d.remote() && !s.openedBy?.startsWith('link:') && d.duty() === 'coordinator' && !leadSessions(guiDir).has(self);
	/** `strict`: questions that cannot be read hold the tab. `automatic`: so does a page, a command or a question mark since his last words. `unsent`: so does his draft; a close that was asked for waits for that instead. */
	const bossReason = async ({ strict = false, automatic = false, unsent = strict, boss }: { strict?: boolean; automatic?: boolean; unsent?: boolean; boss?: BossWait } = {}) => {
		const questions = await d.questions?.().catch(() => undefined);
		if (strict && d.questions && !questions) return 'cannot check for open boss questions';
		return mustStayForBoss({ questions: questions ?? [], branch: s.branch(), explicit: !automatic, draft: unsent ? draft() : undefined }, boss);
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
	const hint = async (c: ExtensionContext, mode: 'alone' | 'held' | 'early') => {
		const text = await reason(c, mode), waits = list(undefined, me(), queue());
		if (!waits.keep.length && told?.startsWith(UNCLEAR)) told = undefined;
		// Its loop starts a turn, and so an idle period, again and again. What holds the tab is said once, until it changes or the boss writes; ready work is said each time.
		// An unclear wait is known by what its todo says: the text about it names only the todo, or lists what another main does now.
		offered = typeof text !== 'string' || mode === 'early' || waits.ready.length ? undefined : waits.keep.length ? UNCLEAR + JSON.stringify([mode, waits.open.filter(t => waits.unclear.includes(t.id)).map(wordsOf)]) : text.replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)/g, '');
		if (offered === undefined || offered !== told) return text;
		quiet = { state: stateOf(mode), until: cfg.now() + RETRY_MS };
		return false;
	};
	const wordsOf = (t: { id: number; metadata?: unknown }) => { const m = t.metadata as { waitsOn?: unknown; until?: unknown } | undefined; return [t.id, m?.waitsOn, m?.until]; };
	const stateOf = (mode: string) => { const waits = list(undefined, me(), queue()); return JSON.stringify([mode, held, waits.open.map(wordsOf), waits.ready, waits.places]); };
	/** What holds the tab was told and nothing here changed since the last full check: Herdr and the server are not asked again before `RETRY_MS`. */
	const stillTold = (mode: 'alone' | 'held') => quiet !== undefined && cfg.now() < quiet.until && quiet.state === stateOf(mode);
	const reason = async (c: ExtensionContext, mode: 'alone' | 'held' | 'early') => {
		if (!eligible() || !towerRunsEnabled(guiDir)) return;
		const waits = list(undefined, me(), queue()), early = mode === 'early';
		if (mode === 'held') return waits.keep.length ? `unclear wait: ${waits.keep.join('; ')}.` : undefined;
		const proper = !early && waits.open.length && !waits.ready.length && !waits.keep.length;
		if (proper && held === undefined) return false;
		if (!early && waits.ready.length && !waits.keep.length) return `Work ready or due: ${waits.ready.map(id => `#${id}`).join(', ')}.`;
		const text = proper ? undefined : waits.keep.length ? reminder({ ...waits, refusal: await unclearRefusal(waits, guiDir, me(), cfg.now()) }, cfg.now(), early) : reminder(waits, cfg.now(), early);
		if (early) return waits.ready.length || waits.keep.length ? text : undefined;
		const route = commandOwner(guiDir, cfg.now(), true) ? ` Only for a wait on the boss: boss_wrap {park:{${waits.open.length ? '' : `until:"${deadline(waits, cfg.now())}",why:"what to watch",`}boss:{need:"what he should give in his language, including any outstanding question verbatim",todo:the waiting todo number,card:the open card id,askAt:first ISO time}}}. Omit absent fields; never leave another question behind.` : '';
		if (!waits.open.length && route && /^waiting for the boss on W\d+$/.test(await bossReason() ?? '')) return `sb: idle with one open card.${route}`;
		const stay = (why: string) => `${why}. Stay open; do not ask again.${route}`;
		if (proper) return stay(held!);
		if (!text || waits.refusal) return text && text + route;
		if (held !== undefined) return stay(held);
		try { await check(c, {}, { unsent: true }); return text + route; }
		catch (e) { return stay((e as Error).message); }
	};
	interface Request {
		state: 'asked' | 'settled' | 'closing'; /** Moves on when a turn settles or another starts: a try to close from before then stops. */ round: number; file?: string; session: string; from?: number; automatic: boolean;
		input?: unknown; closingAt?: number; wrap?: Parameters<AfterAnswer['accept']>[0];
		/** One call, `boss_wrap {summary}`: these words, and nothing about parking. */ summary?: string; one?: true; back?: Pick<Parked, 'until' | 'links' | 'why'>;
		/** The words in his box that hold the close, and since when they stand unchanged. */ draft?: { text: string; since: number };
		/** He wrote after it was accepted: `now` until that is answered, then until when his answer stays on the screen. */ heard?: 'now' | { until: number };
		/** He ran a command after it was accepted: until when its picker or output stays on the screen. */ ran?: number;
		/** The turn that runs was started by a notice of sb or of its own monitors: what extensions add to it asks for nothing either. */ noticed?: true;
		/** Keep the tower's receipt separate from the permission to close, which a new turn invalidates. */
		milestone?: number; cars?: string[]; recheck?: Parameters<AfterAnswer['accept']>[1];
	}
	let pending: Request | undefined;
	let generation = 0;
	/** The close that was asked for: his typing, his commands and sb's own notices only delay it. */
	const asked = () => pending && !pending.automatic && !s.closing?.quitRequested ? pending : undefined;
	const running = () => !!bash || commands > 0;
	/** He ran a command, or one ended: what it shows stays on the screen for a minute. */
	const ran = (at = cfg.now()) => {
		const p = asked();
		if (!p) return;
		p.ran = at + READ_MS;
		say();
		void cfg.sleep(READ_MS).then(again);
	};
	const commanded = (p: Request) => barrier(false) === 'command' || cfg.now() < (p.ran ?? -Infinity);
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
		say();
	};
	/** The line in the pane says what the close waits for now. */
	const say = () => {
		const p = pending;
		if (!p) return line.clear();
		if (p.draft) line.show('draft');
		else if (running()) line.show('command');
		else if (p.heard || p.ran !== undefined) line.show(p.heard === 'now' ? 'answer' : 'read');
		else line.show(p.wrap ? 'wrap' : 'away', p.back);
	};
	/** Notes the draft that holds an accepted close. */
	const drafted = (p: Request) => {
		const text = draft();
		if (text !== p.draft?.text) { p.draft = text === undefined ? undefined : { text, since: cfg.now() }; say(); }
		return p.draft;
	};
	/** After a key: his first letter shows that the tab waits, and an emptied box closes it at once. */
	const typed = () => {
		const p = pending;
		if (!p || p.automatic || s.closing) return;
		const before = p.draft;
		if (!drafted(p) && before) again();
	};
	/** What held an accepted close may be over: try again. The minute look does this too. */
	const again = () => {
		if (pending?.state !== 'asked' || !ctx?.isIdle() || ctx.hasPendingMessages()) return false;
		if (asked() && barrier(false) === 'command') {
			// A missing shell and a long-running command both leave no entry. Never quit over either.
			if (bash && cfg.now() - bash.since >= DRAFT_MS) {
				cancel(undefined, 'no shell command result after 30 minutes', undefined, line.noResult());
			}
			return true;
		}
		if (pending.heard === 'now' && cfg.now() - lastBoss < READ_MS && barrier(false) === 'unanswered') return true; // his message is on its way to its turn
		settle(ctx); return true;
	};
	/** Takes back the last second of a close, when pi has not been asked to quit yet. */
	const reopen = (p: Request) => {
		if (p.file && p.closingAt !== undefined) { changePark(guiDir, p.file, p.closingAt, () => undefined); p.closingAt = undefined; }
		if (!s.closing?.wrapSession && !s.closing?.parking) return;
		if (p.wrap && s.saved.wrapped) p.milestone = s.saved.wrapped;
		p.cars = s.closing.handedCars;
		s.closing = undefined;
		if (s.at?.paneId) void report(cfg.run, 'pane', s.at.paneId, { sb_closing: null }).catch(() => {});
	};
	/** A pause that was asked for outlives his words: he is answered first, and what still waits then goes on closing. A finished tab does not: it would not come back, so he decides anew. */
	const outlives = () => { const p = asked(); return p?.wrap ? undefined : p; };
	const hear = (p: Request) => {
		reopen(p);
		stand(p); generation++;
		p.heard = 'now'; p.draft = undefined;
		say();
	};
	const notify = (what: 'wrap' | 'pause', reason: string, automatic = false, his?: string) => {
		const content = `Not ${what === 'wrap' ? 'wrapped' : 'parked'}: ${reason}`;
		if (automatic) refused(new Error(reason));
		else kit.tell(his ?? content, 'warning');
		pi.sendMessage({ customType: 'straw-boss-close-refused', content, display: false }, { triggerTurn: false });
	};
	const cancel = (late: string | undefined, reason: string | false, from = 'input during shutdown', his?: string) => {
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
		if (p) { mark(null); say(); }
		const ends = s.closing?.wrapSession || s.closing?.parking;
		if (ends) {
			s.closing = undefined;
			if (s.at?.paneId) void report(cfg.run, 'pane', s.at.paneId, { sb_closing: null }).catch(() => {});
		}
		if ((ends || p?.wrap) && s.saved.wrapped) dropWrapped(kit);
		if (p && reason) notify(p.wrap ? 'wrap' : 'pause', reason, p.automatic, his);
	};
	const beforeQuit = (automatic: boolean) => () => {
		try {
			requireReply(automatic);
			const p = pending;
			if (p && !p.wrap) {
				const waits = list(p.input, p.session, requireQueue(p.session));
				if (waits.refusal) throw new Error(waits.refusal);
			}
			if (draft() && !(p && !p.automatic)) throw new Error('Stay open: unsent draft');
			if (!s.closing || !p || p.automatic || !draft() && !commanded(p)) return true; // the first of its two calls: the one before the quit decides
			reopen(p); p.state = 'asked'; p.round++; drafted(p); // he began to type or ran a command in the last second: the close waits for him
			return false;
		}
		catch (error) {
			const message = (error as Error).message;
			if (pending) cancel(undefined, message);
			else if (automatic) refused(error);
			else kit.tell(message, 'warning');
			return false;
		}
	};
	/** `automatic`: nobody asked, so his draft holds it too (`unsent`). `heard`: he wrote since it was accepted, so what was put to him since holds it. `one`: a call that says nothing of parking leaves no unclaimed post behind. */
	async function check(c: ExtensionContext, input: unknown, { automatic = false, unsent = automatic, heard = false, one = false, summary }: { automatic?: boolean; unsent?: boolean; heard?: boolean; one?: boolean; summary?: string } = {}) {
		if (!eligible() || s.saved.successor || s.saved.wrapped || s.stopped || s.closing || s.handing || s.rotating) throw new Error('Only a local coordinator main that is neither the lead nor the command center can park');
		const file = s.file, session = me(), epoch = generation, cwd = c.cwd ?? cfg.cwd();
		const asked = list(input, session, queue());
		if (asked.keep.length) throw new Error(await unclearRefusal(asked, guiDir, session, cfg.now()));
		const { boss, links } = parkRequest(input, asked, cfg.now(), cwd, session, name(), summary);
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
		const [facts] = await Promise.all([probe.gather(), checkBoss({ strict: true, automatic: automatic || heard, unsent, boss })]);
		const { stays } = loops(), why = [...probe.parking(facts), ...(stays ? [stays] : [])];
		if (why.length) throw new Error(`Stay open: ${why.join('; ')}; monitors and event loops do not come back`);
		checkObligations(kit, session, true); // keep claims, but never abandon a handoff, offer, child or reply
		const { pool } = poolAtWrap(guiDir, session, file, s.branch(), cfg.now(), 'park');
		if (one && pool) throw new Error(`Stay open: nobody has claimed your pool posts. Claim or drop them, or leave them there with boss_wrap {park:{}}.\n${pool}`);
		if (c.hasPendingMessages()) throw new Error('Stay open: queued message');
		await vouched(links, boss);
		// An offer, grant or withdrawal can arrive while the server checks the links.
		const park = parkRequest(input, list(input, session, requireQueue(session)), cfg.now(), cwd, session, name(), summary);
		if (park.links.some(link => !links.includes(link))) throw new Error('The waits changed while parking');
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
		return { check, async accept(wrap, recheck) {
			check();
			accept({ file, session, automatic: false, from: s.branch().length, wrap, recheck });
			return { content: [{ type: 'text', text: 'Wrap accepted. This pane closes after your normal final answer. New input or a failed turn cancels it; a wake of your own monitors or loops does not, and a draft of the boss only delays it.' }], details: { pending: true } };
		} };
	}
	/** The answer to a second call while the same request is pending: the first one holds, with its terms. */
	const standing = () => `This ${kind()} is already accepted and stands as first requested. The pane closes after your normal final answer: do not call again. Only to withdraw it or change its terms: boss_wrap {park:false}.`;
	/** Whether `boss_wrap {summary}` closes a tab that comes back: it has open todos, and each waits on something sb can follow. */
	const waitsOnly = (self = me()) => {
		if (pending?.wrap || !eligible(self)) return false;
		const waits = list(undefined, self, queue(self));
		return (!!waits.open.length || !!waits.place || !!waits.loops.length) && !waits.ready.length && !waits.keep.length;
	};
	/** For the refusal of a wrap: the todos that wait, which nobody should delete to close, and what to write where sb cannot read the wait. */
	const waitsAtWrap = async () => {
		if (!eligible()) return;
		const waits = list(), ready = new Set(waits.ready);
		return { ids: waits.open.flatMap(t => ready.has(t.id) ? [] : [t.id]), ...(waits.keep.length && { say: await unclearRefusal(waits, guiDir, me(), cfg.now()) }) };
	};
	/** Whether a tab he ends himself is put away: each wait can be followed, no loop needs this program and no subagent works. */
	const allWait = async (self: string) => {
		if (s.command?.heldAtQuit() || !waitsOnly(self) || loops(self).stays || runningChildren()?.length) return false;
		const { links } = list(undefined, self);
		if (!links.length) return true;
		// One settled link makes this a plain quit. Keep the open set so a landing even a moment later can wake it.
		// Bound the whole request, including connection retries, even if the transport never answers.
		const timeoutMs = 2000, deadline = cfg.now() + timeoutMs;
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<undefined>(done => { timer = setTimeout(() => done(undefined), timeoutMs); });
		const ask = async () => d.ask?.({ cmd: 'park-links', sessions: [self], links }, { start: 'never', timeoutMs, deadline });
		const facts = await Promise.race([ask(), timeout]).catch(() => undefined).finally(() => clearTimeout(timer));
		if (facts?.ok && facts.bossWait === true) return facts.refusal ? false : links;
		// With no server, check the records on disk. Leave unknowns to its next look.
		try {
			const { parkResolver } = await import('./server/waitresolve.ts');
			const resolve = parkResolver(guiDir, cfg.now(), []), open: string[] = [];
			for (const link of links) {
				const fact = await resolve(link);
				if (fact.state !== 'open') return false;
				if (!fact.unknown && !fact.unmet) open.push(link);
			}
			return open;
		} catch { return true; }
	};
	async function request(c: ExtensionContext, input: unknown, { automatic = false, one, summary }: { automatic?: boolean; one?: true; summary?: string } = {}) {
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
		const { file, session, park } = await check(c, input, { automatic, one, summary });
		if (automatic || c.isIdle()) requireReply(automatic);
		accept({ input, file, session, automatic, from: c.isIdle() ? undefined : s.branch().length, back: park, ...(one && { one }), ...(summary && { summary }) });
		return `Parking accepted. This pane closes after your normal final answer and comes back ${park.links.length || park.check ? 'by' : 'at'} ${localTime(park.until)}${park.links.length ? `, or when ${park.links.join(' ')} ends` : park.check ? ', or when its check is ready' : ''}. A message from the boss before that: answer it, and the close goes on by itself. If it changes the plan, boss_wrap {park:false}. A failed turn or another agent's message cancels it. No pool post or ticket.`;
	}
	pi.on('input', e => {
		if (e.source === 'interactive' || e.source === 'rpc') spoke();
		// Only what was typed here carries his name: not an extension's or a program's line, nor one another agent stamped.
		const p = e.source !== 'extension' && !fieldsOf(e.text) && outlives();
		if (p) return void hear(p);
		const who = e.source === 'extension' ? 'a line from an extension' : fieldsOf(e.text) ? `a message from ${cleanLabel(fieldsOf(e.text)?.from) || 'another session'}` : 'a message from the boss';
		if (cancel(e.text, cancelledBy(who), e.source === 'interactive' && !fieldsOf(e.text) ? BOSS : undefined)) return { action: 'handled' };
	});
	pi.on('message_start', ({ message }) => {
		const his = bossInput(message.role === 'custom' ? { ...message, type: 'custom_message' } : { type: 'message', message }), p = outlives();
		if (his) spoke();
		if (p && (his || message.role === 'custom' && message.customType === STANDS)) return his ? hear(p) : undefined;
		if ((p?.heard === 'now' || pending?.noticed) && message.role === 'custom' && message.customType !== 'intercom_message') return; // what extensions add to the turn of his message or of a notice
		if (!pending && !s.closing?.wrapSession || message.role !== 'user' && message.role !== 'custom') return;
		// Its own monitors' wakes, often hours old, sb's idle notices and the role update that can follow one ask for nothing new; what their turn starts is checked at the close. A pause nobody asked for tries again by itself.
		if (pending && pending.state !== 'closing' && !pending.automatic && message.role === 'custom' && (message.customType === OWN_WAKE || message.customType === ENTRY || OWN_WAKES.has(message.customType))) { stand(pending); pending.noticed = true; return; }
		// Unlike input intercepted above, pi stores a started message in this very transcript. Wake without a second copy.
		cancel(undefined, cancelledBy(senderOf(message)));
	});
	pi.on('before_agent_start', () => pending?.heard === 'now' && outlives() ? { message: { customType: STANDS, content: 'sb: the boss wrote while this tab was closing. Answer him first; then the close goes on by itself, so do not call boss_wrap again. Work he asks for is a todo: it keeps the tab open. If he wants the tab open or the plan has changed: boss_wrap {park:false}.', display: false } } : undefined);
	pi.on('agent_start', () => {
		// pi also emits agent_start on a retry. Only input cancels an approval still waiting for the answer.
		retryAt = -Infinity; held = undefined;
		if (s.turnFrom === undefined) {
			s.turnFrom = s.branch().length; s.interrupt = undefined;
		}
		const p = outlives();
		if (p?.state === 'closing') { reopen(p); stand(p); generation++; } // as below
		else if (pending?.state === 'settled') stand(pending); // the message that follows says who started this turn
		else if (pending?.state !== 'asked' && (pending || s.closing?.wrapSession)) cancel(undefined, cancelledBy('a new turn'));
	});
	pi.on('tool_result', e => {
		if (bossInput({ type: 'message', message: { ...e, role: 'toolResult' } })) { spoke(); const p = outlives(); if (p) hear(p); else cancel(undefined, cancelledBy("the boss's answer")); }
		return e.toolName === 'intercom' ? parkedMail(kit, e, () => Boolean(s.remoteOrigin || d.remote() || role() === 'member')) : undefined;
	});
	const settle = (c: ExtensionContext, aborted = false) => {
		const p = pending; if (p?.state !== 'asked') return;
		p.state = 'settled'; p.noticed = undefined;
		const round = ++p.round, gone = () => p !== pending || round !== p.round;
		/** pi says that something is queued or runs, not what: the request waits, and the message that starts decides (message_start). */
		const waits = () => {
			if (p.automatic || p.state !== 'settled' || c.isIdle() && !c.hasPendingMessages()) return false;
			p.state = 'asked';
			return true;
		};
		/** A close that was asked for waits for the words in his box, then leaves the answer to his last message on the screen for a minute. */
		const holds = () => {
			if (p.automatic) return false;
			const held = drafted(p);
			if (held && cfg.now() - held.since >= DRAFT_MS) { cancel(undefined, 'an unsent draft stood in the box for 30 minutes', undefined, line.stale()); return true; }
			if (p.heard === 'now') { p.heard = { until: cfg.now() + READ_MS }; say(); void cfg.sleep(READ_MS).then(again); }
			if (!held && !commanded(p) && !(p.heard && cfg.now() < p.heard.until)) return false;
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
					if (gone() || waits() || holds()) return;
					if (p.milestone && !s.saved.wrapped) {
						p.cars = await p.recheck!() || p.cars;
						if (gone() || waits() || holds()) return;
						recordWrapped(kit, p.milestone);
					}
					p.state = 'closing';
					if (p.milestone) {
						const refused = d.closeSelf(false, 'wrap', beforeQuit(false)); if (refused) throw new Error(refused);
						if (s.closing && p.cars) s.closing.handedCars = p.cars;
						return;
					}
					const result = await p.wrap();
					if (!(result.details as { wrapped?: boolean }).wrapped) throw new Error(result.content[0]?.text ?? 'Wrap refused');
					return;
				}
				if (holds()) return; // first: a message he is writing is answered from the whole conversation
				if (!p.automatic) await small(c); // a pause nobody asked for spends no model call
				if (gone()) return;
				const { file, session, park } = await check(c, p.input, { automatic: p.automatic, heard: !!p.heard, one: p.one, summary: p.summary });
				if (gone() || waits() || holds()) return;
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
		ctx = c;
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
		if (cfg.now() < retryAt || pending || !eligible() || barrier(true)) return false;
		const waits = list(undefined, me(), queue());
		if (!waits.open.length || waits.refusal || justBack()) return false;
		retryAt = cfg.now() + RETRY_MS; held = undefined;
		try { await request(c, {}, { automatic: true }); }
		catch (e) { held = (e as Error).message; return false; }
		retryAt = cfg.now() + HOUR; // accepted: a cancellation after this is told in the tab, so not every ten minutes
		settle(c);
		return true;
	}
	async function afterReceipt(c: ExtensionContext) {
		const waits = list();
		if (!waits.open.length) return 'done';
		if (waits.refusal || !c.isIdle() || pending || justBack()) return 'busy';
		await request(c, { why: 'The train owns the car; only independent waits remain.' }, { automatic: true });
		settle(c);
		return 'parking';
	}
	const holdsHint = () => mustStayForBoss({ questions: [], branch: s.branch() });
	return { eligible, hint, stillTold, hinted: () => { told = offered; }, holdsHint, request, checkBoss, vouched, afterReceipt, afterAnswer, command, barrier, requireReply, beforeQuit, byItself, again, leaving: () => asked() !== undefined && pending!.state !== 'asked', waitsOnly, waitsAtWrap, allWait, requested: () => pending && kind(), standing, generation: () => generation };
}

function normalStop(entries: readonly unknown[]) {
	for (let i = entries.length - 1; i >= 0; i--) {
		const m = (entries[i] as { message?: { role?: string; stopReason?: string } }).message;
		if (m?.role === 'assistant') return m.stopReason === 'stop';
	}
	return false;
}
