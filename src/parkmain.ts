import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { execFileExe } from './exe.mjs';
import { checkObligations } from './pool/wrapobligations.ts';
import { leadSessions } from './lead.ts';
import { changePark, dropWrapped, parkRole, parkedRoles, wakeParked } from './roles.ts';
import { fileRefusal, noteMissed, sessionHeader, sessionsDir } from './revive.ts';
import { waitsInQueue } from './queued.ts';
import { towerRunsEnabled } from './server/towerruns.ts';
import { report } from './herdr.ts';
import { poolAtWrap, sessionWorktrees } from './pool/wrap.ts';
import type { Kit } from './state.ts';
import type { Probe } from './stillruns.ts';
import type { WrapDeps } from './wrapup.ts';
import { ledgerOfBranch } from './todo/replay.ts';
import { commandOwner } from './seat.ts';
import { type BossWait, bossInput, closeReason, conversation, deadline, delegation, mustStayForBoss, parkRequest, reminder, waiting } from './waitparking.ts';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A clean non-repository is a valid session folder. Failure to inspect an actual checkout is not evidence of a clean tree. */
async function cleanTree(cwd: string) {
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, '.git'))) break;
		if (dirname(dir) === dir) return;
	}
	await new Promise<void>((ok, no) => execFileExe('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], { cwd, deadline: 10000, maxBuffer: 65536 }, (err, out) => {
		if (err || out.trim()) no(new Error('Stay open: uncommitted work or checkout status unknown')); else ok();
	}));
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
	let idleSince = cfg.now(), lastBoss = -Infinity, seen = -1, liveFrom = -1;
	const read = () => {
		const latest = conversation(s.branch());
		if (latest.index !== seen) {
			seen = latest.index;
			if (seen >= 0) lastBoss = Math.max(lastBoss, latest.at ?? cfg.now());
		}
		if (liveFrom >= 0 && latest.reply >= liveFrom) liveFrom = -1;
		return latest.answered && liveFrom < 0;
	};
	const spoke = () => { lastBoss = cfg.now(); liveFrom = s.branch().length; };
	pi.on('session_start', () => { idleSince = cfg.now(); lastBoss = -Infinity; seen = liveFrom = -1; read(); });
	const barrier = (automatic: boolean) => {
		const answered = read(), now = cfg.now();
		return closeReason({ automatic, idle: now - idleSince, since: now - lastBoss, answered });
	};
	const requireReply = (automatic = false) => {
		const reason = barrier(automatic);
		if (reason) throw new Error(reason === 'unanswered' ? 'Stay open: unanswered message from the boss' : 'Stay open: the tab or the boss was active recently');
	};
	const list = (input?: unknown) => waiting(ledgerOfBranch(s.branch())?.tasks ?? [], cfg.now(), typeof (input as { watch?: { command?: unknown } })?.watch?.command === 'string', delegation(input, cfg.now()));
	const eligible = () => role() === 'main' && !s.isTower && !s.isTrain && !s.lead && !s.command?.held() && !s.remoteOrigin && !d.remote() && !s.openedBy?.startsWith('link:') && d.duty() === 'coordinator' && !leadSessions(guiDir).has(me());
	const bossReason = async (strict = false, boss?: BossWait) => {
		try { return mustStayForBoss({ questions: await d.questions?.() ?? [], ...(strict && { branch: s.branch(), draft: s.hasUI ? s.ui?.getEditorText?.() : undefined }) }, boss); }
		catch { return strict ? 'cannot check for open boss questions' : undefined; }
	};
	const checkBoss = async (strict = false, boss?: BossWait) => {
		const reason = await bossReason(strict, boss);
		if (reason) throw new Error(`Stay open: ${reason}`);
	};
	const hint = async (c: ExtensionContext) => {
		if (!eligible() || !towerRunsEnabled(guiDir)) return;
		const waits = list(), text = reminder(waits, cfg.now());
		const route = commandOwner(guiDir, cfg.now(), true) ? ` Only for a wait on the boss: boss_wrap {park:{until:"${deadline(waits, cfg.now())}",why:"what to watch",boss:{need:"what he should give in his language, including any outstanding question verbatim",todo:the waiting todo number,card:the open card id,askAt:first ISO time}}}. Omit absent fields; never leave another question behind.` : '';
		if (!waits.open.length && route && /^waiting for the boss on W\d+$/.test(await bossReason() ?? '')) return `sb: idle with one open card.${route}`;
		if (!text || waits.refusal) return text && text + route;
		try { await check(c, { until: deadline(waits, cfg.now()), why: 'wait' }); return text + route; }
		catch (e) { return `${(e as Error).message}. Stay open; do not ask again.${route}`; }
	};
	let pending: { input: unknown; file: string; session: string; automatic: boolean; closingAt?: number; settling?: boolean } | undefined;
	let generation = 0;
	const cancel = (late?: string) => {
		// pi drains input between shutdown() and session_shutdown. Once asked to quit it cannot stay open.
		if (s.closing?.quitRequested) {
			if (pending && s.closing.parking) {
				if (late) noteMissed(guiDir, pending.file, cfg.now(), 'input during shutdown', late);
				wakeParked(guiDir, pending.session, 'A message arrived while this pane was closing.');
				return true;
			}
			return;
		}
		generation++;
		if (pending?.closingAt !== undefined) changePark(guiDir, pending.file, pending.closingAt, () => undefined);
		pending = undefined;
		if (s.closing?.wrapSession || s.closing?.parking) {
			s.closing = undefined;
			if (s.at?.paneId) void report(cfg.run, 'pane', s.at.paneId, { sb_closing: null }).catch(() => {});
			if (s.saved.wrapped) dropWrapped(kit);
		}
	};
	const beforeQuit = (automatic: boolean) => () => {
		try { requireReply(automatic); return true; }
		catch (error) { cancel(); if (automatic) refused(error); else kit.tell((error as Error).message, 'warning'); return false; }
	};
	async function check(c: ExtensionContext, input: unknown) {
		if (!eligible() || s.saved.successor || s.saved.wrapped || s.stopped || s.closing || s.handing || s.rotating) throw new Error('Only a local coordinator main that is neither the lead nor the command center can park');
		const file = s.file, session = me(), epoch = generation, cwd = c.cwd ?? cfg.cwd();
		const { boss } = parkRequest(input, list(input), cfg.now(), cwd, session, name());
		const requireSeat = () => { if (boss && !commandOwner(guiDir, cfg.now(), true)) throw new Error('Stay open: no command center holds the seat'); };
		requireSeat();
		if (!towerRunsEnabled(guiDir)) throw new Error('Stay open: tower runs are off; this server cannot wake you');
		const { all, ps, sessions } = await d.reach.read();
		const workspace = all.find(w => w.workspace_id === s.at.workspaceId);
		if (!workspace) throw new Error('Stay open: the workspace is missing');
		if (!workspace.tokens?.tower || !sessions.some(x => x.id === workspace.tokens?.tower)) throw new Error('Stay open: no live tower serves this workspace');
		if (!ps.some(p => p.workspace_id === s.at.workspaceId && p.pane_id !== s.at.paneId && !p.tokens?.sb_closing)) throw new Error('Stay open: closing the last pane would close this workspace');
		const problem = file && fileRefusal(file, { root: sessionsDir(cfg.env), checkout: workspace.worktree?.checkout_path });
		if (!file || problem || sessionHeader(file)?.id !== session || sessionHeader(file)?.cwd !== cwd) throw new Error(`Cannot reopen this session: ${problem ?? 'session id or folder differs'}`);
		for (const dir of new Set([cwd, ...sessionWorktrees(file, s.branch())])) await cleanTree(dir);
		const [facts] = await Promise.all([probe.gather(), checkBoss(true, boss)]);
		const why = probe.verdict(facts);
		if (why.length) throw new Error(`Stay open: ${why.join('; ')}; monitors and loops do not come back`);
		checkObligations(kit, session, true); // keep claims, but never abandon a handoff, offer, child or reply
		poolAtWrap(guiDir, session, file, s.branch(), cfg.now(), 'park');
		if (c.hasPendingMessages()) throw new Error('Stay open: queued message');
		if (waitsInQueue(guiDir, session, file, cfg.now())) throw new Error('Stay open: you hold a place in a resource line or launch queue');
		const park = parkRequest(input, list(input), cfg.now(), cwd, session, name());
		if (park.links.length || boss) {
			const facts = await d.ask?.({ cmd: 'park-links', sessions: [session], links: park.links }, { start: 'never' });
			if (boss && facts?.bossWait !== true) throw new Error('Stay open: the server cannot monitor a boss wait');
			if (!facts?.ok || facts.refusal) throw new Error(`Stay open: ${facts?.refusal ?? facts?.error ?? 'cannot verify open links'}`);
		}
		requireSeat();
		if (epoch !== generation || session !== me() || s.file !== file || !eligible() || s.stopped || s.closing) throw new Error('The session changed while parking');
		return { file, session, park };
	}
	async function request(c: ExtensionContext, input: unknown, automatic = false) {
		if (input === false) {
			if (s.closing?.quitRequested) throw new Error('Too late to cancel: pi is already quitting');
			if (!pending && !s.closing?.wrapSession) throw new Error('No parking or wrap to cancel');
			cancel(); return 'Cancelled. This session stays open.';
		}
		if (pending) throw new Error('Parking already requested; cancel with park:false');
		// A tool call in the current turn can only queue a request: its final answer is not written yet.
		// No park record or close can start until that turn settles and the answer passes the gate.
		if (automatic || c.isIdle()) requireReply(automatic);
		const { file, session } = await check(c, input);
		if (automatic || c.isIdle()) requireReply(automatic);
		pending = { input, file, session, automatic };
		return 'Parking accepted. End your turn now; new input or boss_wrap {park:false} cancels before close. No pool post or ticket.';
	}
	pi.on('input', e => {
		if (e.source === 'interactive' || e.source === 'rpc') spoke();
		if (cancel(e.text)) return { action: 'handled' };
	});
	pi.on('message_start', ({ message }) => {
		if (bossInput(message.role === 'custom' ? { ...message, type: 'custom_message' } : { type: 'message', message })) spoke();
		if ((pending || s.closing?.wrapSession) && (message.role === 'user' || message.role === 'custom')) {
			// Unlike input intercepted above, pi stores a started message in this very transcript. Wake without a second copy.
			cancel();
		}
	});
	pi.on('agent_start', () => { if (pending || s.closing?.wrapSession) cancel(); });
	pi.on('tool_result', e => {
		if (bossInput({ type: 'message', message: { ...e, role: 'toolResult' } })) { spoke(); cancel(); }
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
	const settle = (c: ExtensionContext) => {
		const p = pending; if (!p || p.settling) return;
		p.settling = true;
		setImmediate(async () => {
			try {
				if (p !== pending || !c.isIdle() || c.hasPendingMessages()) return void (p === pending && cancel());
				requireReply(p.automatic);
				await small(c);
				if (p !== pending) return;
				const { file, session, park } = await check(c, p.input);
				if (p !== pending || file !== p.file || session !== p.session || !c.isIdle() || !s.at.paneId) throw new Error('The session is no longer idle');
				requireReply(p.automatic);
				parkRole(guiDir, file, s.at.paneId, p.closingAt = cfg.now(), park);
				const refused = d.closeSelf(false, 'park', beforeQuit(p.automatic)); if (refused) throw new Error(refused);
			} catch (e) {
				if (p === pending) { cancel(); if (p.automatic) refused(e); else kit.tell(`Not parked: ${(e as Error).message}`, 'warning'); }
			}
		});
	};
	pi.on('agent_settled', (_, c) => { idleSince = cfg.now(); read(); settle(c); });
	async function afterReceipt(c: ExtensionContext) {
		const waits = list();
		if (!waits.open.length) return 'done';
		if (waits.refusal || !c.isIdle() || pending) return 'busy';
		await request(c, { until: deadline(waits, cfg.now()), why: 'The train owns the car; only independent waits remain.' }, true);
		settle(c);
		return 'parking';
	}
	return { hint, request, checkBoss, afterReceipt, barrier, requireReply, beforeQuit, requested: () => !!pending };
}
