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
import { deadline, mustStayForBoss, parkRequest, reminder, waiting } from './waitparking.ts';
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

export function parkMain(kit: Kit, d: WrapDeps, probe: Probe, name: () => string) {
	const { s, pi, role, cfg, guiDir, me } = kit;
	const list = (input?: unknown) => waiting(ledgerOfBranch(s.branch())?.tasks ?? [], cfg.now(), typeof (input as { watch?: { command?: unknown } })?.watch?.command === 'string');
	const eligible = () => role() === 'main' && !s.isTower && !s.isTrain && !s.lead && !s.remoteOrigin && !d.remote() && !s.openedBy?.startsWith('link:') && d.duty() === 'coordinator' && !leadSessions(guiDir).has(me());
	const bossReason = async (strict = false) => {
		try { return mustStayForBoss({ questions: await d.questions?.() ?? [], ...(strict && { branch: s.branch(), draft: s.hasUI ? s.ui?.getEditorText?.() : undefined }) }); }
		catch { return strict ? 'cannot check for open boss questions' : undefined; }
	};
	const checkBoss = async (strict = false) => {
		const reason = await bossReason(strict);
		if (reason) throw new Error(`Stay open: ${reason}`);
	};
	const hint = async (c: ExtensionContext) => {
		if (!eligible() || !towerRunsEnabled(guiDir)) return;
		const waits = list(), text = reminder(waits, cfg.now());
		if (!text || waits.refusal) return text;
		try { await check(c, { until: deadline(waits, cfg.now()), why: 'wait' }); return text; }
		catch (e) { return `${(e as Error).message}. Stay open; do not ask again.`; }
	};
	let pending: { input: unknown; file: string; session: string; closingAt?: number; settling?: boolean } | undefined;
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
	async function check(c: ExtensionContext, input: unknown) {
		if (!eligible() || s.saved.successor || s.saved.wrapped || s.stopped || s.closing || s.handing || s.rotating) throw new Error('Only a local coordinator main, not the lead, can park');
		const file = s.file, session = me(), epoch = generation, cwd = c.cwd ?? cfg.cwd();
		parkRequest(input, list(input), cfg.now(), cwd, session, name());
		if (!towerRunsEnabled(guiDir)) throw new Error('Stay open: tower runs are off; this server cannot wake you');
		const { all, ps, sessions } = await d.reach.read();
		const workspace = all.find(w => w.workspace_id === s.at.workspaceId);
		if (!workspace) throw new Error('Stay open: the workspace is missing');
		if (!workspace.tokens?.tower || !sessions.some(x => x.id === workspace.tokens?.tower)) throw new Error('Stay open: no live tower serves this workspace');
		if (!ps.some(p => p.workspace_id === s.at.workspaceId && p.pane_id !== s.at.paneId && !p.tokens?.sb_closing)) throw new Error('Stay open: closing the last pane would close this workspace');
		const problem = file && fileRefusal(file, { root: sessionsDir(cfg.env), checkout: workspace.worktree?.checkout_path });
		if (!file || problem || sessionHeader(file)?.id !== session || sessionHeader(file)?.cwd !== cwd) throw new Error(`Cannot reopen this session: ${problem ?? 'session id or folder differs'}`);
		for (const dir of new Set([cwd, ...sessionWorktrees(file, s.branch())])) await cleanTree(dir);
		const [facts] = await Promise.all([probe.gather(), checkBoss(true)]);
		const why = probe.verdict(facts);
		if (why.length) throw new Error(`Stay open: ${why.join('; ')}; monitors and loops do not come back`);
		checkObligations(kit, session, true); // keep claims, but never abandon a handoff, offer, child or reply
		poolAtWrap(guiDir, session, file, s.branch(), cfg.now(), 'park');
		if (c.hasPendingMessages()) throw new Error('Stay open: queued message');
		if (waitsInQueue(guiDir, session, file, cfg.now())) throw new Error('Stay open: you hold a place in a resource line or launch queue');
		if (epoch !== generation || session !== me() || s.file !== file || !eligible() || s.stopped || s.closing) throw new Error('The session changed while parking');
		return { file, session, park: parkRequest(input, list(input), cfg.now(), cwd, session, name()) };
	}
	async function request(c: ExtensionContext, input: unknown) {
		if (input === false) {
			if (s.closing?.quitRequested) throw new Error('Too late to cancel: pi is already quitting');
			if (!pending && !s.closing?.wrapSession) throw new Error('No parking or wrap to cancel');
			cancel(); return 'Cancelled. This session stays open.';
		}
		if (pending) throw new Error('Parking already requested; cancel with park:false');
		const { file, session } = await check(c, input);
		pending = { input, file, session };
		return 'Parking accepted. End your turn now; new input or boss_wrap {park:false} cancels before close. No pool post or ticket.';
	}
	pi.on('input', e => { if (cancel(e.text)) return { action: 'handled' }; });
	pi.on('message_start', ({ message }) => {
		if ((pending || s.closing?.wrapSession) && (message.role === 'user' || message.role === 'custom')) {
			cancel(typeof message.content === 'string' ? message.content : message.content.map(part => part.type === 'text' ? part.text : '[attachment]').join('\n'));
		}
	});
	pi.on('agent_start', () => { if (pending || s.closing?.wrapSession) cancel(); });
	pi.on('tool_result', e => {
		if (e.toolName !== 'intercom' || e.isError || (e.details as {delivery?: string} | undefined)?.delivery !== 'queued') return;
		const to = (e.input as {to?: unknown})?.to ?? (e.details as {recipientLabel?: unknown})?.recipientLabel;
		if (typeof to !== 'string' || to.includes('@')) return;
		const rows = parkedRoles(guiDir).filter(r => r.park.session === to || r.park.name === to || to.length >= 8 && r.park.session.startsWith(to));
		if (rows.length === 1) wakeParked(guiDir, rows[0]!.park.session, 'A local intercom message is waiting in the broker mailbox.');
	});
	pi.on('agent_settled', (_, c) => {
		const p = pending; if (!p || p.settling) return;
		p.settling = true;
		setImmediate(async () => {
			try {
				if (p !== pending || !c.isIdle() || c.hasPendingMessages()) return void (p === pending && cancel());
				await small(c);
				if (p !== pending) return;
				const { file, session, park } = await check(c, p.input);
				if (p !== pending || file !== p.file || session !== p.session || !c.isIdle() || !s.at.paneId) throw new Error('The session is no longer idle');
				parkRole(guiDir, file, s.at.paneId, p.closingAt = cfg.now(), park);
				const refused = d.closeSelf(false, 'park'); if (refused) throw new Error(refused);
			} catch (e) {
				if (p === pending) { cancel(); kit.tell(`Not parked: ${(e as Error).message}`, 'warning'); }
			}
		});
	});
	return { hint, request, checkBoss, requested: () => !!pending };
}
