import { seatMain, seatSessions } from '../seat.ts';
import type { Procs } from "./procs.ts";
import { stillAllowed } from "../link/jobadmit.ts";
import type { HerdrRun, Session } from "../herdr.ts";
import { panes } from "../herdr.ts";
import {requestFor,giveTurns,grantReady} from './giveturn.ts';
import {devicePool,findItem,updateItem} from '../pool/store.ts';
import {giveOf} from '../pool/give.ts';
import {decide,sendDecision} from './giveverdict.ts';
import {encodePool} from '../link/pool.ts';
import {seatReporter,switchReceipts} from './seatdigest.ts';
import { boxWarning, reportList } from '../link/reports.ts';
import {tieChild,tieQuery} from './childtie.ts';
import {sessionsDir} from '../revive.ts';
import {startRefusal} from '../pool/night.ts';
import {claimLine,queueDrain,nightHead,nightState,sendSelf,flushRules,queueRule,untoldClaims} from './boxnight.ts';
import {handleOf} from './unitstop.ts';
import {ruleText} from '../pool/night.ts';
import { dutyOf,waitFolders } from './boxwaits.ts';
import { REPORT_CAP, type HolderOptions } from "../link/holdertypes.ts";
import type { LinkService } from "../link/service.ts";
import { restrictLabel } from "../link/text.ts";
import { localeOf } from "../locale.ts";
import { raiserRefusal } from "./allywait.ts";
import type { Asks } from "./asks.ts";
import { createLinkWaits, isOpen, type LinkWaits, readWaits } from "./linkwaits.ts";
import type { Slot } from "./record.ts";
import type { Towers } from "./towertypes.ts";
import { sendStanding } from "./standingsend.ts";
import { standingReach } from "./waitreach.ts";
import { listServices } from "./towerstore.ts";
import { nameOf } from "../reach.ts";
import { handovers, successorOf } from "../peertargets.ts";
import {pullOp} from './poolpull.ts';
import { placeOf, pushOp } from "./poolwire.ts";
import { createCapAdjust } from "./capadjustops.ts";
import { createDigest } from "../digest.ts";
import type { AdjustSink } from "../link/capwire.ts";
import { createDeliver } from "./jobdeliver.ts";
import { isStandingPane, standingOf } from "../standing.ts";
import { createApproval, slotCards } from "./evidenceapprove.ts";
import { createEvidence } from "./evidencerun.ts";
import { createJobs, type Jobs } from "./jobops.ts";
import type { Remote } from "./remote.ts";
import { createJobRunner } from "./jobrun.ts";
import { heldHere } from "../hold.ts";
import type { IntercomLike } from "./kit.ts";

// The wait router wired into the sb server (docs/specs/2026-11-21-box-mac-waits.md): its seams to the link holder (sends as a workspace's tower identity, a device's caps), to the tower service (a line from a tower identity, a card), and
// the holder ops sessions and runs ask it through (`device-resolve`, `wait-act`, `wait-cancel`, `waits-read`). Kept out of main.ts.

const WAIT_TICK_MS = 60_000;
type Answer = { ok: boolean; error?: string; [key: string]: unknown };

export interface StartWaits {
	busyLines?():string[];
	slot: Slot;
	env: NodeJS.ProcessEnv;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	run: HerdrRun;
	sessions(): Promise<Session[]>;
	towers(): Towers | undefined;
	link(): LinkService | undefined;
	stops: (() => void)[];
	/** Auto mode's switch: a card is parked while it is on. */
	autoOn?(): boolean;
	/** The asks the towers made for their mains (asks.ts): a box's notice about one goes to its main. */
	asks?: { find(ask: string): { for: string; workspace: string; device: string } | undefined } & Partial<Pick<Asks, "open">>;
	/** A test's clock for the sweep; none starts the minute timer. */
	tickMs?: number | false;
	/** The server's intercom client and identity: the job wire's lines to the session that asked (jobdeliver.ts). */
	client?(): Pick<IntercomLike, "isConnected" | "send"> | undefined;
	serverId?: string;
	/** The server's owner registry (procs.ts), read when used: a box's job exec is an owner of what it starts. */
	owners?(): Pick<Procs, "hello" | "bye"> | undefined;
	/** What was sent to the machines (remote.ts): an item or a job is on record before it goes. */
	remote?(): Pick<Remote, "keeps" | "note"> | undefined;
}
export interface WaitsHub {
	router: LinkWaits;
	/** What the holder hands the router (HolderOptions `waits`). */
	holder: NonNullable<HolderOptions["waits"]>;
	/** The holder ops of a session or a run. */
	op(body: Record<string, unknown>, from: string): Promise<Answer>;
	/** A notice of this device's own to the standing main of its delegate device (boxnotice.ts), as the tower identity of one of `workspaces`, else of any the server runs; answers why it did not go. */
	toDelegate(text: string, what: string, workspaces: readonly string[]): Promise<string | undefined>;
	/** Whether the delegate device may read of a main of this device: not when another device opened it, or the main whose work it took over (allywait.ts `raiserRefusal`; `openedFor`, what its pane says). Undefined when no delegate is named. */
	delegateHears(session: string, openedFor?: string): boolean | undefined;
	/** A box's worker cap moved by a standing main (capadjustops.ts): the holder's sink (HolderOptions `capAdjust`). */
	capAdjust: AdjustSink;
	/** The job wire (jobops.ts): the holder's sink (HolderOptions `jobs`) and the minute's look. */
	jobs: Jobs;
	/** The link jobs this box runs for `team`, as unit rows of its unit-status (jobrun.ts). */
	jobUnits(team: string, share: string | undefined): { unit: string; state: string; monitors: string[] }[];
}

export function startLinkWaits(o: StartWaits): WaitsHub {
	const sentTo = o.remote ? { remote: o.remote } : {};
	const net = async () => {
		const [sessions, ps] = await Promise.all([o.sessions(), panes(o.run)]);
		return { sessions, ps };
	};
	const delegateHears = (session: string, openedFor?: string) => {
		const link = o.link(), device = link?.config().delegate?.device;
		if (!device) return undefined;
		if (openedFor !== undefined && openedFor !== device && openedFor !== link!.holder?.deviceId) return false;
		const handed = handovers(o.slot.stateDir), line = [session, ...[...handed.keys()].filter((id) => successorOf(id, handed, '') === session)];
		return line.every((id) => raiserRefusal(o.slot, id, { id: device, short: device.slice(0, 6), label: 'the delegate' }, o.now()) === undefined);
	};
	const report = (id: string, opener: string | undefined, team: string, device: string) => {
		const link = o.link();
		return link?.policyMode?.() === 'unattended' && link.config().delegate?.device === device && link.levelOf(device) === 'dispatch' && link.holder?.attendedOf?.(team,device) === true && delegateHears(id, opener?.startsWith('link:') ? opener.slice(5) : undefined) === true;
	};
	const notifySeat=seatReporter(o.slot.stateDir);
	const reports=()=>o.link()?.holder?.boxReports?.()??[];
	const tellSeat=async()=>{
		const all=reports(),h=o.link()?.holder;
		if(h&&o.link()?.policyMode()==='attended'){
			for(const it of devicePool(o.slot.stateDir)??[])if(it.away?.pending)await sendDecision(o.slot.stateDir,it,h,o.now).catch((e:Error)=>o.log('give-verdict-pending',{item:it.id,reason:e.message}));
			await giveTurns(o.slot.stateDir,o.now,h,id=>all.some(b=>grantReady(b,id,o.now()))).catch((e:Error)=>o.log('give-turn-pending',{reason:e.message}));
		}
		if(!h?.deviceId||o.link()?.policyMode()!=='attended'||h.poolCaughtUp?.()===false)return;
		await flushRules(o.slot.stateDir,o.now(),(tm,to,m)=>h.sendPool(tm,to,m));
		const self=untoldClaims(o.slot.stateDir).filter(r=>h.attendedOf(r.team,r.device)===false);
		// A replayed finish is durable before the first live unit sample after a restart.
		const unseen=new Map<string,{device:string;label:string}>();
		for(const it of devicePool(o.slot.stateDir)??[]){
			const a=it.away;if(a?.give&&a.finished&&it.state==='sent'&&h.attendedOf(a.team,a.device)===false&&!all.some(b=>b.device===a.device&&o.now()-b.at<=180000))unseen.set(a.device,{device:a.device,label:a.label});
		}
		if(!all.length&&!self.length&&!unseen.size)return;
		const duty=dutyOf({slot:o.slot} as Parameters<typeof dutyOf>[0],await net()),now=o.now();
		const waits=waitFolders(o.slot).flatMap(ws=>readWaits(o.slot,ws).entries.filter(w=>w.dir==='in'&&w.handle&&isOpen(w)));
		for(const b of all){
			if(now-b.at>180000||!h.capsFor(b.team,b.device).includes(REPORT_CAP))continue;
			const signals=b.reports.rows.flatMap(r=>{
				const q=waits.filter(w=>w.team===b.team&&w.device===b.device&&w.handle===r.handle).sort((x,y)=>y.since-x.since)[0];
				const token=q?.wait??(r.idle?`idle:${r.idle}`:undefined);return token?[{main:r.handle,token}]:[];
			});
			if(duty)signals.push(...switchReceipts(o.slot.stateDir,duty.id,b.device,b.reports));
			await h.sendPool(b.team,b.device,{...nightHead(),op:'got',what:'status',seat:duty?handleOf(h.deviceId,duty.id):'-',signals,lines:o.busyLines?.()??[]}).catch((e:Error)=>o.log('report-status-failed',{text:e.message}));
		}
		if(!duty)return;
		const text:string[]=[],commits:(()=>void)[]=[];
		for(const sample of all)await notifySeat(duty.id,now,sample,undefined,(line,commit)=>{text.push(line);commits.push(commit);});
		for(const b of unseen.values())await notifySeat(duty.id,now,{...b,reports:{rows:[],more:0,sb:'',points:0},at:now},undefined,(line,commit)=>{text.push(line);commits.push(commit);});
		for(const r of self)await notifySeat(duty.id,now,{device:r.device,label:r.label??'box',reports:{rows:[],more:0,sb:'',points:0},at:now},undefined,(line,commit)=>{text.push(line);commits.push(commit);},r.message);
		if(text.length&&await o.towers()?.post(duty.ws,[duty.id],text.join('\n'),'box_report',{}))for(const commit of commits)commit();
	};
	const router = createLinkWaits({
		report,
		slot: o.slot, now: o.now, log: o.log, locale: () => localeOf(o.env, o.slot.stateDir), net, ...(o.autoOn ? { autoOn: o.autoOn } : {}),
		post: (ws, to, text, kind, extra) => o.towers()?.post(ws, to, text, kind, extra) ?? Promise.resolve(false),
		send: async (ws, req) => {
			const link = o.link(), identity = o.towers()?.identityOf(ws);
			if (!link || !identity) return { ok: false, code: "no_tower", error: "no tower or link holder runs for this workspace" };
			return link.request({ op: "send", device: req.device, ...(req.report && {report:true}), ...(req.team ? { team: req.team } : {}), text: req.text, reply: false, ...(req.wait ? { wait: req.wait } : {}), ...(req.inReplyTo ? { inReplyTo: req.inReplyTo } : {}) }, identity, true);
		},
		caps: (team, device, report) => o.link()?.holder?.capsFor(team, device, report) ?? [],
		deviceId: () => o.link()?.holder?.deviceId,
		selfLabel: () => restrictLabel(o.link()?.holder?.deviceLabel ?? "this computer"),
		workspaces: () => listServices(o.slot).map((r) => r.workspace),
		// The boss's delegate (D14): link config's (the policy file's on an unattended device), the level this device gives it, its roster entry, and the tower's notice for its answer.
		delegate: () => o.link()?.config().delegate, level: (device) => o.link()?.levelOf(device) ?? "reply",
		stillMember: (team, device) => !!o.link()?.holder?.member(team, device),
		member: (device) => ((r) => (r?.ok ? { team: r.team, label: r.label, short: r.short, attended: o.link()?.holder?.attendedOf?.(r.team, device) } : undefined))(o.link()?.holder?.resolveTeammate(device)),
		notify: (ws, text, key) => o.towers()?.runs.notice(ws, text, key) ?? false,
		unattended: () => o.link()?.policyMode() === "unattended",
		box: (team, device) => {
			const link = o.link();
			if (!link?.holder) return undefined;
			return link.policyMode?.() === 'attended' && link.holder.attendedOf?.(team, device) === false;
		},
		unitMains: (team, device) => ((u) => (u && !u.stale ? u.mains : undefined))(o.link()?.holder?.unitsSeen().find((x) => x.team === team && x.device === device)),
	});
	if (o.tickMs !== false) {
		const timer = setInterval(() => void router.tick().then(() => o.towers()?.retryWaits()).then(tellSeat).catch((e: Error) => o.log("link-wait-tick-failed", { error: e.message.slice(0, 160) })), o.tickMs ?? WAIT_TICK_MS);
		timer.unref?.();
		o.stops.push(() => clearInterval(timer));
	}
	const served = (ws: string | undefined) => (ws !== undefined && o.towers()?.identityOf(ws) ? ws : undefined);
	/** The workspace a session or a tower identity is in, from the broker and Herdr. */
	const wsOf = async (from: string) => {
		const n = await net(), me = n.sessions.find((s) => s.id === from);
		return n.ps.find((p) => p.pane_id === me?.herdrLocation?.paneId)?.workspace_id;
	};
	// The box's towers read an applied adjustment in their digest at their next run, which it does not start (review R-F008).
	const digest = createDigest(o.run, o.now), note = (text: string) => { for (const r of listServices(o.slot)) void digest.note(r.workspace, text).catch(() => undefined); };
	const capAdjust = createCapAdjust({ stateDir: o.slot.stateDir, now: o.now, log: o.log, holder: () => o.link()?.holder, ...sentTo, attended: () => o.link()?.policyMode() === "attended", note });
	const deliver = createDeliver({ stateDir: o.slot.stateDir, sessions: o.sessions, panes: () => panes(o.run), client: () => o.client?.(), serverId: o.serverId ?? "sb-server", log: o.log });
	// A box's runner (jobrun.ts): a sender that left the roster, fell below dispatch, or lost the box to another controller's hold has its queued and running jobs stopped at the next look.
	const allowed = (rec: { team: string; from: string }) => {
		const holder = o.link()?.holder, m = holder?.member(rec.team, rec.from), held = heldHere(o.slot.stateDir, o.now())?.device;
		if (!holder) return undefined;
		return stillAllowed(held ? { heldBy: held } : {}, { member: Boolean(m), senderAttended: m?.attended === true, level: o.link()?.levelOf(rec.from) ?? "none", from: rec.from });
	};
	let jobs: Jobs | undefined;
	const owner = { hello: (h: { pid: number; started: string; birth?: string; id: string; cwd: string }) => void o.owners?.()?.hello(h).catch((e: Error) => o.log("job-owner-refused", { id: h.id, error: e.message.slice(0, 120) })), bye: (id: string) => void o.owners?.()?.bye(id) };
	const runner = createJobRunner({ stateDir: o.slot.stateDir, now: o.now, log: o.log, send: (rec, m) => jobs?.send(rec, m), project: (team) => o.link()?.holder?.policyOf(team)?.project, allowed, env: o.env, owner });
	// The device that serves evidence (evidenceapprove.ts, evidencerun.ts): its standing mains approve each query, else the boss's list; a requester that left the team gets nothing more.
	const send = (rec: Parameters<Jobs["send"]>[0], m: Parameters<Jobs["send"]>[1]) => jobs?.send(rec, m), sessions = { sessions: o.sessions, panes: () => panes(o.run) };
	const approval = createApproval({ stateDir: o.slot.stateDir, now: o.now, log: o.log, send, standing: () => standingOf(sessions, undefined), tell: (to, text) => deliver.send(to, text, "evidence_request", false), cards: slotCards(o.slot, o.now, () => o.autoOn?.() === true, o.log) });
	const evidence = createEvidence({ stateDir: o.slot.stateDir, now: o.now, log: o.log, send, approval, env: o.env, label: () => restrictLabel(o.link()?.holder?.deviceLabel ?? "this computer"), allowed: (rec) => (o.link()?.holder && !o.link()!.holder!.member(rec.team, rec.from) ? "the requester left the team" : undefined) });
	jobs = createJobs({ stateDir: o.slot.stateDir, now: o.now, log: o.log, holder: () => o.link()?.holder, ...sentTo, attended: () => o.link()?.policyMode() === "attended", deliver, handlers: { job: runner, evidence } });
	if (o.tickMs !== false) {
		const timer = setInterval(() => void jobs.tick().catch((e: Error) => o.log("job-tick-failed", { error: e.message.slice(0, 160) })), o.tickMs ?? WAIT_TICK_MS);
		timer.unref?.();
		o.stops.push(() => clearInterval(timer));
	}
	const resolve = (device: unknown) => {
		const holder = o.link()?.holder;
		if (typeof device !== "string" || !device) return { ok: false as const, error: "a device is named by its label, short id, or id" };
		return holder ? holder.resolveTeammate(device) : { ok: false as const, error: "No link holder is running" };
	};
	return {
		router, capAdjust: capAdjust.sink, jobs, jobUnits: (team, share) => runner.units(team, share),
		holder: {
			// Only a workspace whose tower the server runs routes a wait: a resident pi tower holds no identity to wake mains or answer the device with, and its ledger would be swept by nobody (BMWR-F002).
			take: (item, ws) => router.take(item, served(ws)), orphan: (item, asker, ws) => router.orphan(item, asker, served(item.reply && listServices(o.slot).find(s => s.id === item.reply!.tower)?.workspace) ?? served(ws)),
			openOn: (device) => {
				const by: Record<string, string[]> = {};
				for (const ws of listServices(o.slot)) for (const w of readWaits(o.slot, ws.workspace).entries) if (w.dir === "in" && w.device === device && w.handle && isOpen(w)) (by[w.handle] ??= []).push(`L${w.n}`);
				return by;
			},
			// C4: a box's notice about an ask this computer made reaches the main that asked, in a line the server writes; the notice itself stays in the Link notices.
			notice: (n) => {
				const ask = o.asks?.find(n.ref);
				if (!ask || ask.device !== n.device) return;
				const why = n.kind === "inbox-stuck" ? "it waits in its inbox and no run took it yet" : n.kind === "inbox-refused" ? "no tower could be opened for it there" : "it sent a notice about it (the Link notices show it)";
				void o.towers()?.post(ask.workspace, [ask.for], `${restrictLabel(n.label)} could not take your message yet: ${why}. Your ask stays open; its answer still comes to you.`, "link_notice", { peer: { label: restrictLabel(n.label), short: n.device.slice(0, 6) } });
			},
		},
		delegateHears,
		async toDelegate(text, what, workspaces) {
			const link = o.link(), holder = link?.holder, device = link?.config().delegate?.device;
			if (!link || !holder) return "no link holder runs";
			if (!device) return "the policy names no delegate";
			const target = holder.resolveTeammate(device);
			if (!target.ok) return target.error;
			if (!holder.deviceOnline(target.team, target.id)) return `${restrictLabel(target.label)} is offline`;
			let why = "the sb server runs no tower here";
			for (const ws of new Set([...workspaces, ...listServices(o.slot).map((s) => s.workspace)])) {
				const identity = o.towers()?.identityOf(ws);
				if (!identity) continue;
				try {
					await sendStanding({ now: o.now, ws, identity, link: (b) => link.request(b, identity, true), asks: { open: () => { throw new Error("a notice asks nothing"); } }, waits: router, log: o.log }, target, "notice", text, what);
					return undefined;
				} catch (error) { why = (error as Error).message; }
			}
			return why;
		},
		async op(body, from) {
			try {
				switch (body.op) {
					case "device-resolve": {
						// `raise` (a main's `waitsOn`): a main an ally run opened raises a wait on its opener only (allywait.ts).
						const target = resolve(body.device), no = body.raise === true && target.ok ? raiserRefusal(o.slot, from, target, o.now()) : undefined;
						if (no) return { ok: false, error: no };
						// A wait that names no owner (`owner: ""`; an older session sends none and is not checked) on a device whose boss does not watch its list (field 2026-12-05): warned when its status shows no standing main, never refused.
						const holder = o.link()?.holder, reach = body.raise === true && target.ok && typeof body.owner === "string" && !body.owner.trim() && holder && holder.attendedOf(target.team, target.id) !== true
							? standingReach(target.label, holder.unitsSeen().find((u) => u.team === target.team && u.device === target.id), holder.capsFor(target.team, target.id)) : undefined;
						return reach ? { ...target, warning: reach.warn } : target;
					}
					case "wait-act": return { ok: true, text: await router.act(from, String(body.id ?? ""), body.state, typeof body.message === "string" ? body.message : undefined) };
					case 'report-close': {
						const target = resolve(body.device);
						if (!target.ok) return target;
						return {ok:true, count:await router.closeReports(from,target.id)};
					}
					case "wait-cancel-one":
					case "wait-cancel": {
						const target = resolve(body.device);
						if (!target.ok) return target;
						const id = body.wait;
						if (body.op === "wait-cancel-one" || id !== undefined) {
							if (typeof id !== "string" || !/^(?:L[1-9]\d*|[0-9a-f]{32})$/.test(id)) throw new Error("wait must be L<n> or the 32-hex wire id");
							const count = await router.cancel(from, target.id, id);
							if (!count) throw new Error(`No open wait ${id} of yours to ${target.label}`);
							return { ok: true, count, text: `Withdrew ${id} to ${target.label}.` };
						}
						const count = (o.towers()?.dropWaits(from, target.short) ?? 0) + await router.cancel(from, target.id);
						return { ok: true, count, text: count ? `Withdrew ${count} open wait${count > 1 ? "s" : ""} to ${target.label}; it is told.` : `You have no open wait to ${target.label}.` };
					}
					case "waits-read": {
						const teams = Array.isArray(body.teams) ? (body.teams.filter((t) => typeof t === "string") as string[]) : undefined;
						const target = typeof body.device === "string" ? o.link()?.holder?.resolveTeammate(body.device, teams) : undefined;
						if (body.device !== undefined && !target?.ok) return { ok: false, error: target?.error ?? "No device resolved" };
						const device = target?.ok ? target.id : undefined, ws = teams ? undefined : await wsOf(from);
						if (body.boxes === true && !teams) {
							const boxes=await router.boxes(from,device,typeof body.wait==='string'?body.wait:undefined), main=typeof body.main==='string'?body.main:undefined;
							const all=reports().filter(b=>(!device||b.device===device)&&(!main||b.reports.rows.some(r=>r.name===main||r.handle.startsWith(main))));
							if(main&&all.length!==1)throw Error('Choose a unique main and device');
							const items=devicePool(o.slot.stateDir)??[];
							const lines=all.flatMap(b=>[reportList(`${restrictLabel(b.label)} · ${o.now()-b.at<180000?'online':'last seen '+new Date(b.at).toISOString()}`,b.reports,o.now(),main),...items.filter(it=>it.away?.device===b.device&&it.away.give&&it.state==='sent').map(it=>`${it.id} ${JSON.stringify(it.away!.give!.to)} ${it.away!.finished?'finished '+JSON.stringify(it.away!.finished):it.away!.begun?'begun':'queued'}`)]);
							for(const r of nightState(o.slot.stateDir).rules??[])if(!device||device===r.device)lines.push(`${r.message.op==='rule'?'Pickup rule':r.message.until?'Drain until '+new Date(r.message.until).toISOString():'End drain'} ${r.device.slice(0,6)} ${new Date(r.message.at).toISOString()}: ${r.got?'confirmed':'queued'}`);
							for(const r of nightState(o.slot.stateDir).received)if(!r.message.lost&&(!r.message.ended||!r.told||r.told<r.message.round)&&(!device||device===r.device)&&(!main||r.message.main.startsWith(main))&&o.link()?.holder?.attendedOf(r.team,r.device)===false)lines.push(JSON.stringify(`${r.label} ${claimLine(r.message)}`));
							const list=boxes.map(w=>JSON.stringify(`${w.id} ${w.label} ${w.kind} ${w.handle??''} ${all.some(b=>w.handle&&b.reports.missing?.includes(w.handle))?'raiser absent ':''}${w.what}${w.text?' '+w.text:''}`));
							return {ok:true,boxes,summary:lines.length?[...list,...lines].join('\n'):undefined,note:boxWarning};
						}
						return { ok: true, ...(device ? { filteredDevice: device } : {}), waits: router.view({ device, ...(teams ? { teams } : { workspaces: ws ? [ws] : [], ...(typeof body.wait === "string" ? { wait: body.wait } : {}) }) }) };
					}
					case "standing-send": {
						// D13: a main's `call_tower` `standing`: a question (why blocked) or a notice (milestone) for a teammate device's standing main, sent by the code as the workspace's tower identity; an opened main reaches only its opener.
						const n = await net(), me = n.sessions.find((s) => s.id === from), pane = me && n.ps.find((p) => p.pane_id === me.herdrLocation?.paneId), ws = pane?.workspace_id, identity = ws ? o.towers()?.identityOf(ws) : undefined;
						if (!me || pane?.tokens?.sb_role !== "main" || !ws) return { ok: false, error: "Only a main of this computer calls a teammate's standing main this way" };
						const link = o.link(), target = resolve(body.device), kind = body.kind === "question" || body.kind === "notice" || body.kind === 'approval' ? body.kind : undefined;
						if (!target.ok) return target;
						if (!kind) return { ok: false, error: "standing is a question (why blocked) or a notice (why milestone)" };
						const no = raiserRefusal(o.slot, from, target, o.now());
						if (no) return { ok: false, error: no };
						if (!identity || !link || !o.asks?.open) return { ok: false, error: "The sb server runs no tower for your workspace or no link holder, so nothing was sent" };
						const asks = { open: o.asks.open.bind(o.asks) };
						const isReport = body.report === true && pane.tokens.sb_duty !== 'worker' && report(from, pane.tokens.sb_opened_by, target.team, target.id);
						if (body.report === true && !isReport) throw new Error('Only a report may ask its attended dispatch delegate');
						const direct = isReport && link.holder?.capsFor(target.team, target.id, true).includes(REPORT_CAP) === true;
						if (kind === 'approval') {
							if (!isReport) throw new Error('An approval goes only to this box’s delegate');
							if (!direct || ['integrator','releaser'].includes(pane.tokens.sb_duty ?? '')) return {ok:true,legacy:true};
							const question = String(body.message ?? '').trim();
							if (!question) throw new Error('An approval needs a question');
							const result = await router.reportApproval(ws, {id:from, name:nameOf(me) || from}, question);
							return {ok:true,...result};
						}
						const owner = typeof body.main === 'string' ? body.main.trim() : '';
						if (body.main !== undefined) {
							if (seatMain(o.slot.stateDir, 'boxes', 'local', 'standing', n.sessions, n.ps)?.session.id !== from && !seatSessions(o.slot.stateDir, 'leads').has(from)) throw new Error('Only the box duty or a lead names a box main here');
							if (!owner || owner.length > 40 || /[\p{C}]/u.test(owner)) throw new Error('Name one box main in at most 40 characters');
							if (link.holder?.attendedOf(target.team, target.id) !== false || !link.holder.capsFor(target.team,target.id).includes(REPORT_CAP)) throw new Error('Named delivery needs a newer unattended device');
						}
						const sent = await sendStanding({ now: o.now, ws, identity, link: (b) => link.request(isReport ? {...b,report:true} : b, identity, true), asks, waits: router, log: o.log }, target, kind, String(body.message ?? ""), String(body.what ?? ""), { id: from, name: nameOf(me) || from }, owner, direct);
						// The moment a notice goes past a wait the sender holds from that device (field 2026-11-26: box 1 told the Mac's standing main each step of nine of its questions): say where a note on it goes.
						const held = kind === "notice" ? router.ofDevice(target.id).filter((w) => w.dir === "in" && w.wait && (w.kind === "wait" || w.kind === "question") && (w.claimedBy ? w.claimedBy.id === from : !!w.toldTo?.some((m) => m.id === from))).map((w) => `L${w.n}`) : [];
						return { ok: true, ...sent, ...(held.length ? { text: `${sent.text} You hold ${held.join(", ")} from ${restrictLabel(target.label)}: a note on one goes in its thread (linkWait state note), to the main there that waits on it, not to its standing main; done or declined closes it.` } : {}) };
					}
					case 'give-line': {
						const h=o.link()?.holder,rec=findItem(o.slot.stateDir,String(body.item)),it=rec?.item,f=it?.from,c=it?.claim;
						if(!rec||!h||!it||!f?.give||f.give.line||f.finished||!c||c.by!==from||!h.reportDelegate(f.team,f.device)||!delegateHears(from))throw Error('request a turn for your own active give');
						const name=(await o.sessions()).find(x=>x.id===from)?.name??from.slice(0,8),line=String(body.line),est=String(body.est),cap=String(body.cap);
						const give={...f.give,line,est,cap};requestFor(give,'give-check',it.task.subject,o.now());
						updateItem(o.slot.stateDir,rec.key,it.id,c.n,x=>({...x,from:{...x.from!,give,warned:undefined}}));
						await h.sendPool(f.team,f.device,{op:'line',item:it.id,pushId:f.pushId,round:c.n,line,est,cap,name});
						return {ok:true,text:`Requested ${line}. Wait for its grant before starting.`};
					}
					case 'box-self': {
						let device=body.device;
						if(body.child!==undefined){
							const q=tieQuery(body),got=q&&q.child===from&&tieChild(sessionsDir(o.env),q);
							if(!got||!('tie' in got))throw Error('No verified parent for this claim');
							from=got.tie.parent;device=o.link()?.config().delegate?.device;
						}
						const h=o.link()?.holder,t=resolve(device);
						if(!t.ok)return t;
						if(!h?.deviceId||!h.capsFor(t.team,t.id,true).includes(REPORT_CAP))return {ok:true,legacy:true};
						const n=await net(),me=n.sessions.find(s=>s.id===from),p=me&&n.ps.find(p=>p.pane_id===me.herdrLocation?.paneId);
						if(!p||p.tokens?.sb_role!=='main'||p.tokens.sb_duty==='worker'||!report(from,p.tokens.sb_opened_by,t.team,t.id)||h.policyOf(t.team)?.share!=='status')throw Error('Only a report may send its own claim');
						let reason='another box won';
						const won=await sendSelf(o.slot.stateDir,t.team,t.id,handleOf(h.deviceId,from),String(body.ticket),o.now(),(team,id,m)=>h.sendPool(team,id,m),h.deviceOnline(t.team,t.id),h.boxPeers(t.team),from,h.deviceId,()=>{reason='another main of this box has it';});
						return {ok:true,text:won?'Claim recorded':`Stop ${body.ticket}: ${reason}. Do not release it at the tracker. Take the next ticket.`};
					}
					case 'box-drain': case 'box-rule': case 'give-check': case 'report-stop': case 'give-verdict': {
						const duty=dutyOf({slot:o.slot} as Parameters<typeof dutyOf>[0],await net()),h=o.link()?.holder;
						if(!h||duty?.id!==from||o.link()?.policyMode()!=='attended')throw Error('Only the local box duty may do that');
						if(body.op==='give-verdict'){
							if(body.decision!=='accept'&&body.decision!=='return')throw Error('expected accept or return');
							const it=decide(o.slot.stateDir,String(body.item),body.decision,typeof body.why==='string'?body.why:undefined);
							await sendDecision(o.slot.stateDir,it,h,o.now).catch((e:Error)=>o.log('give-verdict-pending',{item:it.id,reason:e.message}));
							return {ok:true,text:`${it.id} verdict queued; no receipt yet`};
						}
						const t=h.resolveTeammate(String(body.device));if(!t.ok)return t;
						if(h.attendedOf(t.team,t.id)!==false||!h.capsFor(t.team,t.id,body.op==='box-rule').includes('report.v1'))throw Error('that box needs a newer sb');
						if(body.op==='box-rule'){
							await queueRule(o.slot.stateDir,t.team,t.id,ruleText(body.text),o.now(),(tm,to,m)=>h.sendPool(tm,to,m));
							return {ok:true,text:'Pickup rule queued; tower-mode and freezes still apply.'};
						}
						const status=h.boxReports().find(b=>b.device===t.id&&b.team===t.team)?.reports;
						if(body.op==='box-drain'){
							if(status?.jobs===undefined)throw Error('Drain needs a current report from the upgraded box to its delegate');
							const until=await queueDrain(o.slot.stateDir,t.team,t.id,body.until,o.now(),(tm,to,m)=>h.sendPool(tm,to,m));
							return {ok:true,text:`${until?'Drain until '+new Date(until).toISOString():'End drain'} queued. Check the next box report.`};
						}
						const rows=status?.rows??[];
						const g=body.op==='give-check'?giveOf(body.give as Record<string,unknown>):undefined,query=g?.replaces??g?.to??String(body.main),hit=rows.filter(r=>r.handle.startsWith(query)||r.name===query).map(r=>r.handle);
						if(g){
							if(g.replaces&&status?.jobs===undefined)throw Error('Switch needs a newer sb on the box');
							const pending=nightState(o.slot.stateDir).rules?.find(r=>r.device===t.id&&r.message.op==='drain')?.message;
							const no=startRefusal({now:o.now(),until:Math.max(status?.drain??0,pending?.op==='drain'?pending.until:0)});if(no)throw Error(no);
						}
						if(g?.line)requestFor(g,'give-check',String(body.what),o.now());
						if(!g&&!body.request)for(const line of status?.closed??[]){
							const handle=line.split(' ')[0]!;
							if(handle.startsWith(query)&&line.endsWith('(open work needs manual revival)')&&!hit.includes(handle))hit.push(handle);
						}
						if((!g||query!=='new')&&hit.length!==1)throw Error('name a unique report of this box');
						if(!g){const result=await h.requestUnitStop(t.team,t.id,{handle:hit[0]!,mode:'quit',reason:body.request?'report-wrap':'report-close'});return result.ok?{ok:true,text:'Request queued, not closed. Read the next box status.'}:result;}
						try{encodePool({op:'push',pushId:'0'.repeat(32),item:'p_aaaaaaaaaa',push:{repo:'x'.repeat(100),task:{subject:String(body.what),description:g.brief,anchor:String(body.check),metadata:{branch:g.branch,base:g.base,limits:g.limits}},posted:{at:o.now(),name:'x'.repeat(160)},give:g}});}catch{throw Error(`${g.files?.at(-1)?.name??'give'} does not fit; push a commit instead`);}
						return {ok:true,text:'ready'};
					}
					case 'pool-pull': case "pool-push": {
						// A main's `pool post` with `device` (docs/specs/2026-12-02-todo-pool.md §3, Phase C): its own item, pushed by code (poolwire.ts).
						const n = await net(), me = n.sessions.find((s) => s.id === from), pane = me && n.ps.find((p) => p.pane_id === me.herdrLocation?.paneId), ws = pane?.workspace_id, identity = ws ? o.towers()?.identityOf(ws) : undefined;
						if (!me || !(pane?.tokens?.sb_role==='main' || pane?.tokens?.sb_role==='tower' && body.op==='pool-pull' && body.approve===true)) return { ok: false, error: "Only a local main requests a pull; a posting tower may approve one" };
						const duty=dutyOf({slot:o.slot} as Parameters<typeof dutyOf>[0],n)?.id===from;
						if(body.op==='pool-push'&&findItem(o.slot.stateDir,String(body.item))?.item.device?.give&&!duty)throw Error('only the box duty gives work');
						if(body.op==='pool-pull')return await pullOp(o.link()?.holder,placeOf({stateDir:o.slot.stateDir,now:o.now,log:o.log,holder:()=>o.link()?.holder,...sentTo,attended:()=>o.link()?.policyMode()==='attended'}),{from,duty,device:String(body.device??''),item:String(body.item??''),approve:body.approve===true});
						return await pushOp(placeOf({ stateDir: o.slot.stateDir, now: o.now, log: o.log, holder: () => o.link()?.holder, ...sentTo, attended: () => o.link()?.policyMode() === "attended" }), { from, name: nameOf(me) || from, item: String(body.item ?? ""), ...(ws ? { ws } : {}), ...(identity ? { identity } : {}), ...(o.asks?.open ? { asks: { open: o.asks.open.bind(o.asks) } } : {}) });
					}
					case "cap-adjust": {
						// A2 (the boss's decision, 2026-12-06): a standing main moves a linked box's worker cap by up to ±2 with no boss; a late answer comes to it as a notice from its workspace's tower identity.
						const n = await net(), me = n.sessions.find((s) => s.id === from), pane = me && n.ps.find((p) => p.pane_id === me.herdrLocation?.paneId), ws = pane?.workspace_id;
						if (!me || !isStandingPane(pane)) return { ok: false, error: "Only a standing main of this computer moves a box's worker cap; anyone else asks the standing main, or the boss" };
						return await capAdjust.request({ session: from, main: nameOf(me) || from, device: String(body.device ?? ""), delta: body.delta, why: body.why, tell: (text) => void (ws && o.towers()?.post(ws, [from], `sb: ${text}`, "link_notice", {})) });
					}
					case "link-job": {
						// link_job (jobops.ts): any session of this computer, a subagent too; approve and decline only from a pane that says it is a standing main.
						const n = await net(), me = n.sessions.find((s) => s.id === from), pane = me && n.ps.find((p) => p.pane_id === me.herdrLocation?.paneId);
						return await jobs.op(body, { session: from, name: (me && nameOf(me)) || from.slice(0, 8), ...(pane?.workspace_id ? { ws: pane.workspace_id } : {}), standing: isStandingPane(pane) });
					}
					default: return { ok: false, error: "unknown request" };
				}
			} catch (error) {
				return { ok: false, error: (error as Error).message, ...((error as NodeJS.ErrnoException).code === 'not_sent' && {code:'not_sent'}) };
			}
		},
	};
}
