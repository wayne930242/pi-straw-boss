import { CanonError, cutBytes, dec, enc, readStr, str } from "./canon.ts";
import { claimable, type Evidence, type Item, type Links, type PoolTask, type PoolWorker, withHistory } from "../pool/rule.ts";
import { queueStamp, untilOf } from "../pool/timeblock.ts";
import { itemWaits } from "../pool/waits.ts";
import { parseLinks } from '../pool/links.ts';
import { checkTask } from "../pool/task.ts";

// The link messages of the work pool across devices (docs/specs/2026-12-02-todo-pool.md §8, Phase C): the home pushes an item to a teammate's device, the target stores it and acks, the home writes `sent`
// and confirms, and only then may the target offer it. The home takes back a push not acked in 10 minutes and cancels an ack that comes later; it never takes back a `sent` item. A message rides the queued
// `tower` kind as its seventh field (kinds.ts), so straw-relay needs no new kind, and goes only while every teammate lists `pool.v1` in its caps. Pure: the codec and the transitions, no IO.

export {poolHeadlines} from './poolheadlines.ts';
export const POOL_CAP = "pool.v1";
/** A push the target has not acked this long goes back to its home's pool. */
export const PUSH_ACK_MS = 10 * 60_000;
/** The largest JSON body of a pool message; a task larger than this is not pushed. */
export const POOL_BODY = 64 * 1024;
import {giveOf,finishOf,type Give,type Finish} from '../pool/give.ts';
import {MAX_DRAIN,ruleText,ticketPattern} from '../pool/night.ts';
const OPS = ['drain','self','rule','got','line','begun','finished','verdict','grant',"push", "ack", "confirm", "cancel", "refuse", "done", "pull"] as const;
export type PoolOp = (typeof OPS)[number];
/** What a push carries: the task without what is this computer's own (its sessions' runs, a branch binding by path, the pool mark, the owner), its repository's folder name, and the worker the target opens. */
export interface PushBody { give?:Give; repo: string; task: PoolTask; posted: { name?: string; at: number }; worker?: PoolWorker; ask?: string }
export type PoolWire = { pushId: string; item: string } & (
	| {op:'drain';round:number;at:number;until:number}
	| {op:'rule';round:number;text:string;at:number}
	| {op:'self';round:number;main:string;ticket:string;at:number;ended?:true;lost?:true;done?:true;name?:string;alive?:boolean}
	| {op:'got';round:number;what:'finished'|'self'|'status'|'rule'|'drain';seat?:string;signals?:{main:string;token:string}[];lines?:string[]}
	| {op:'line';round:number;line:string;est:string;cap:string;name:string}
	| {op:'begun'|'finished'|'grant';round:number;report?:Finish;back?:string}
	| {op:'verdict';round:number;decision:'accept'|'return';why?:string}
	| { op: "push"; push: PushBody; approvedPull?:true }
	| { op: "ack" | "confirm" | "cancel" | "pull" }
	| { op: "refuse"; why: string }
	| { op: "done"; sha?: string; evidence: Evidence[] });

/** An item a box received as its board names it to the whole team (§8, Phase C): its id, its state there, the name of the main that holds it, and its newest passing sha. No task text and no ticket id. */
export interface WirePoolItem { item: string; state: string; holder: string; sha?: string }
export const WIRE_POOL_STATES = ["open", "claimed", "done", "dropped"] as const;
/** A teammate as the pool's placement reads it from the holder: the roster's attended flag, whether every member of its team lists `pool.v1`, the hold its board echoes, and its capacity row (points, not hundredths). */
export interface PoolTarget { team: string; device: string; label: string; short: string; attended: boolean; poolOk: boolean; heldBy?: string; cap?: { points: number; budget?: number; load1: number; cores: number; at: number } }

const UID = /^[A-Za-z0-9_-]{1,64}$/, HEX32 = /^[0-9a-f]{32}$/, ITEM = /^p_[a-z2-7]{10}$/, REPO = /^[A-Za-z0-9._-]{1,100}$/, SHA = /^[0-9a-f]{7,64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** One line: controls and line breaks become spaces, cut to `max` bytes. */
const line = (text: string, max: number) => cutBytes(text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " "), max).trim();
const text = (v: unknown, max: number) => (typeof v === "string" ? cutBytes(v, max) : undefined);

/** The task as it leaves its home: no `metadata.herdr` (session paths), `boundBranch` (a path of this computer), `pool`, and no owner. */
export function wireTask(t: PoolTask): PoolTask {
	// A link wait is a fact of this computer. Do not send it, or silently release the task by stripping its blocker.
	const links = parseLinks(t.metadata?.waitsOn);
	if (links && links !== 'invalid') throw new CanonError('a task waiting on local board links stays here; clear its wait before pushing it');
	const { owner: _o, ...rest } = t, metadata = isObject(t.metadata) ? (({ herdr: _h, boundBranch: _b, pool: _p, ...m }) => m)(t.metadata) : undefined;
	return { ...rest, ...(metadata ? { metadata } : {}) } as PoolTask;
}
const evidenceOf = (v: unknown): Evidence[] => (Array.isArray(v) ? v : []).filter(isObject).slice(-5).flatMap((e) => (typeof e.command === "string" && (e.result === "pass" || e.result === "fail") ? [{ command: line(e.command, 200), result: e.result, at: line(String(e.at ?? ""), 40), ...(typeof e.sha === "string" && SHA.test(e.sha) ? { sha: e.sha } : {}) }] : []));
function pushBodyOf(v: unknown): PushBody {
	if (!isObject(v) || typeof v.repo !== "string" || !REPO.test(v.repo) || v.repo === "." || v.repo === "..") throw new CanonError("a push names its repository by one folder name");
	if (!isObject(v.task) || typeof v.task.subject !== "string" || !v.task.subject.trim()) throw new CanonError("a push carries a task with a subject");
	if (!isObject(v.posted) || typeof v.posted.at !== "number") throw new CanonError("a push says when it was posted");
	const w = v.worker, worker = isObject(w) && typeof w.branch === "string" ? { branch: line(w.branch, 100), ...(typeof w.base === "string" ? { base: line(w.base, 100) } : {}), ...(typeof w.model === "string" ? { model: line(w.model, 120) } : {}) } : undefined;
	if (v.ask !== undefined && (typeof v.ask !== "string" || !HEX32.test(v.ask))) throw new CanonError("an ask id is 32 lowercase hex digits");
	// The task passes the check a post passes (pool/task.ts; review RV-F002): points 0 to 10, text fields text, metadata an object; it keeps its uid and its evidence, cleaned.
	const raw = wireTask({ ...(v.task as PoolTask), subject: line(v.task.subject, 200) }), uid = typeof raw.uid === "string" && UID.test(raw.uid) ? raw.uid : undefined;
	let checked: PoolTask;
	try { checked = checkTask(raw); } catch (error) { throw new CanonError(`a push's task: ${(error as Error).message}`); }
	const task: PoolTask = { ...(uid ? { uid } : {}), ...checked, ...(v.task.evidence !== undefined ? { evidence: evidenceOf(v.task.evidence) } : {}) };
	return { ...(v.give!==undefined&&{give:giveOf(isObject(v.give)?v.give:{})}), repo: v.repo, task, posted: { at: v.posted.at, ...((n) => (n ? { name: line(n, 40) } : {}))(text(v.posted.name, 160)) }, ...(worker ? { worker } : {}), ...(typeof v.ask === "string" ? { ask: v.ask } : {}) };
}
export function encodePool(m: PoolWire): Buffer {
	if (!HEX32.test(m.pushId)) throw new RangeError("a push id is 32 lowercase hex digits");
	if (!ITEM.test(m.item)) throw new RangeError("an item id is p_ and ten base32 characters");
	const body = 'round' in m ? JSON.stringify(m) : m.op === "push" ? JSON.stringify(m.push) : m.op === "refuse" ? JSON.stringify({ why: line(m.why, 300) }) : m.op === "done" ? JSON.stringify({ ...(m.sha ? { sha: m.sha } : {}), evidence: evidenceOf(m.evidence) }) : "";
	if (Buffer.byteLength(body) > POOL_BODY) throw new RangeError(`a pool message holds at most ${POOL_BODY} bytes`);
	return enc(str(m.op), str(m.pushId), str(m.item), str(body));
}
/** A pool message read strictly: an op this build knows, a push id, an item id, and the body of its op; anything else throws CanonError. */
export function decodePool(b: Uint8Array): PoolWire {
	const [op, pushId, item, body] = dec(b, 4).map((f) => readStr(f)) as [string, string, string, string];
	if (!(OPS as readonly string[]).includes(op)) throw new CanonError("a pool op this build does not know");
	if (!HEX32.test(pushId)) throw new CanonError("a push id is 32 lowercase hex digits");
	if (!ITEM.test(item)) throw new CanonError("an item id is p_ and ten base32 characters");
	if (Buffer.byteLength(body) > POOL_BODY) throw new CanonError("a pool message is too large");
	const head = { pushId, item };
	if (op === 'pull' || op === "ack" || op === "confirm" || op === "cancel") return { ...head, op };
	let v: unknown;
	try { v = JSON.parse(body); } catch { throw new CanonError("a pool message's body is JSON"); }
	if (op === "push") return { ...head, op, push: pushBodyOf(v) };
	if(op==='drain'||op==='self'||op==='rule'||op==='got'||op==='line'||op==='begun'||op==='finished'||op==='verdict'||op==='grant'){
		if(!isObject(v)||typeof v.round!=='number'||!Number.isSafeInteger(v.round)||v.round<1)throw new CanonError('invalid give round');
		const round=v.round;
		if(op==='got'){
			if(v.what!=='drain'&&v.what!=='rule'&&v.what!=='self'&&v.what!=='finished'&&v.what!=='status')throw new CanonError('invalid receipt');
			if(v.what!=='status')return {...head,op,round,what:v.what};
			if(typeof v.seat!=='string'||!/^([a-f0-9]{16}|-)$/.test(v.seat)||!Array.isArray(v.signals)||v.signals.length>100||!Array.isArray(v.lines)||!v.lines.every(l=>typeof l==='string'&&/^[-_a-z0-9]{1,40}$/.test(l)))throw new CanonError('invalid duty status');
			const signals=v.signals.map(s=>{if(!isObject(s)||typeof s.main!=='string'||!/^[a-f0-9]{16}$/.test(s.main)||typeof s.token!=='string'||s.token.length>128)throw new CanonError('invalid duty signal');return {main:s.main,token:s.token};});
			return {...head,op,round,what:v.what,seat:v.seat,signals,lines:v.lines};
		}
		if(op==='drain'||op==='self'||op==='rule'){
			if(typeof v.at!=='number'||!Number.isSafeInteger(v.at)||v.at<0||v.at>8640000000000000)throw new CanonError('invalid report time');
			if(op==='drain'){
				if(typeof v.until!=='number'||!Number.isSafeInteger(v.until)||v.until>8.64e15||v.until!==0&&(v.until<=v.at||v.until-v.at>MAX_DRAIN))throw new CanonError('invalid drain deadline');
				return {...head,op,round,at:v.at,until:v.until};
			}
			if(op==='rule')return {...head,op,round,at:v.at,text:ruleText(v.text)};
			if(typeof v.main!=='string'||!/^[a-f0-9]{16}$/.test(v.main)||typeof v.ticket!=='string'||!ticketPattern.test(v.ticket)||round!==(v.ended===true?2:1))throw new CanonError('invalid self claim');
			return {...head,op,round,at:v.at,main:v.main,ticket:v.ticket,...(v.ended===true&&{ended:true,...(v.lost===true&&{lost:true}),...(v.done===true&&{done:true}),...(typeof v.name==='string'&&{name:line(v.name,80)}),...(typeof v.alive==='boolean'&&{alive:v.alive})})};
		}
		if(op==='line'){
			if(typeof v.line!=='string'||!/^[-a-z0-9]{1,32}$/.test(v.line)||typeof v.est!=='string'||typeof v.cap!=='string'||typeof v.name!=='string')throw new CanonError('bad line request');
			return {...head,op,round,line:v.line,est:line(v.est,32),cap:line(v.cap,32),name:line(v.name,40)};
		}
		if(op==='verdict'){
			if(v.decision!=='accept'&&v.decision!=='return')throw new CanonError('invalid verdict');
			return {...head,op,round,decision:v.decision,...(typeof v.why==='string'&&{why:line(v.why,2000)})};
		}
		if(op==='finished')return {...head,op,round,report:{...finishOf({metadata:{report:v.report}}),...(isObject(v.report)&&v.report.last===true&&{last:true})}};
		return {...head,op,round,...(op==='begun'&&typeof v.back==='string'&&{back:line(v.back,300)})};
	}
	if (op === "refuse") return { ...head, op, why: line(isObject(v) && typeof v.why === "string" ? v.why : "", 300) };
	return { ...head, op: "done", ...(isObject(v) && typeof v.sha === "string" && SHA.test(v.sha) ? { sha: v.sha } : {}), evidence: evidenceOf(isObject(v) ? v.evidence : undefined) };
}

/** The repository's folder name a push names: the last part of the item's project. */
export const repoName = (project: string) => project.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "";
interface PushFacts { pool: readonly Item[]; now: number; who?: string; link: Links }
/** Only the home under the item lock can verify waits. A saved landing alone cannot rule out a reopened dependency. */
export function pushBody(it: Item, ask?: string): PushBody;
export function pushBody(it: Item, ask: string | undefined, facts: PushFacts): PushBody | undefined;
export function pushBody(it: Item, ask?: string, facts?: PushFacts): PushBody | undefined {
	if (facts) {
		if (!claimable(it, facts.pool, facts.now, facts.who, facts.link)) return;
	} else if (itemWaits(it).length || it.until !== undefined) {
		throw new CanonError("a push with local board links or a deadline needs the home's check");
	}
	// Legacy task waits were never part of the record checked above. Never strip them to make the transfer possible.
	if (untilOf(it.task.metadata?.until) !== undefined) throw new CanonError("a task with a local deadline stays here");
	return { ...(it.device?.give&&{give:it.device.give}),repo: repoName(it.project), task: wireTask(it.task), posted: { at: it.posted.at, ...(it.posted.name ? { name: it.posted.name } : {}) }, ...(it.device?.worker ? { worker: it.device.worker } : {}), ...(ask ? { ask } : {}) };
}

/** Keep queue entry at home in case of a timeout or return. The push body still carries only the original post time. */
export function pushed(it: Item, o: { team: string; device: string; label: string; pushId: string; now: number; ask?: string }): Item {
	return { ...it, ...queueStamp(it, o.now), state: "sending", away: { ...(it.device?.give&&{give:it.device.give,round:1}), team: o.team, device: o.device, label: o.label, pushId: o.pushId, at: o.now, ...(o.ask ? { ask: o.ask } : {}) }, history: withHistory(it, { at: o.now, what: "pushed", by: o.label }) };
}
/** A push not acked in 10 minutes goes back to the home's pool; a `sent` one never does. */
export const revertDue = (it: Item, now: number) => it.state === "sending" && it.away !== undefined && now - it.away.at >= PUSH_ACK_MS;
export function reverted(it: Item, now: number, why = "its device sent no ack in 10 min"): Item {
	const { away, ...rest } = it;
	return { ...rest, state: "open", history: withHistory(it, { at: now, what: "returned", by: away?.label, why }) };
}
const ours = (it: Item | undefined, m: { pushId: string }, from: string) => it?.away !== undefined && it.away.pushId === m.pushId && it.away.device === from && (it.state === "sending" || it.state === "sent");

/** A message at the item's home from `from`: an ack writes `sent` and is confirmed, and an ack of a push that is no longer out is cancelled; a refusal takes the item back with its reason. */
export function homeTake(it: Item | undefined, m: PoolWire, from: string, now: number): { item?: Item; reply?: PoolWire; done?: true } {
	const head = { pushId: m.pushId, item: m.item };
	if (m.op === "ack") {
		if (!ours(it, m, from)) return { reply: { ...head, op: "cancel" } };
		return { ...(it!.state === "sending" ? { item: { ...it!, state: "sent", away: { ...it!.away!, acked: now }, history: withHistory(it!, { at: now, what: "sent", by: it!.away!.label }) } as Item } : {}), reply: { ...head, op: "confirm" } };
	}
	if (m.op === "refuse" && ours(it, m, from)) return { item: reverted(it!, now, `refused by ${it!.away!.label}: ${m.why || "no reason"}`) };
	// Done on the box: done here, with its sha and evidence; a done of a push no longer out changes nothing, so its poster is told once.
	if (m.op === "done" && !it?.away?.give && ours(it, m, from)) return { done: true, item: { ...it!, state: "done", runs: it!.runs + 1, task: { ...it!.task, ...(m.evidence.length ? { evidence: m.evidence } : {}) }, last: { at: now, outcome: "done", by: it!.away!.label, ...(m.sha ? { sha: m.sha } : {}) }, history: withHistory(it!, { at: now, what: "done", by: it!.away!.label }) } };
	return {};
}
/** What a box owes its home for a received item that ended here: `done` with its sha and evidence, or a refusal for one dropped here; none once reported or before the confirm. */
export function reportOf(it: Item): PoolWire | undefined {
	const f = it.from;
	if (!f || f.reported !== undefined || f.confirmed === undefined) return undefined;
	if (it.state === "done") return { op: "done", pushId: f.pushId, item: it.id, ...(it.last?.sha && SHA.test(it.last.sha) ? { sha: it.last.sha } : {}), evidence: evidenceOf(it.task.evidence) };
	if (it.state === "dropped") {
		const last = it.history.at(-1);
		return { op: "refuse", pushId: f.pushId, item: it.id, why: line(last?.what === "refused" && last.why ? last.why : `dropped there${last?.why ? ` (${last.why})` : ""}`, 300) };
	}
	return undefined;
}
/** The text the home's poster gets once a pushed item is done. */
export const doneText = (it: Item) => `pool_done: pool item ${it.id} «${it.task.subject}» was done on ${it.away?.label ?? "a teammate's device"}${it.last?.sha ? ` (sha ${it.last.sha.slice(0, 12)})` : ""}${it.task.evidence?.length ? `; evidence: ${it.task.evidence.slice(-3).map((e) => `${e.command} ${e.result}`).join("; ")}` : ""}.`;

/** The target's copy of a pushed item: open, but offered only once its home confirms it. */
export function receivedItem(p: PushBody, o: { item: string; pushId: string; team: string; device: string; label: string; project: string; now: number }): Item {
	return { v: 1, id: o.item, project: o.project, kind: "once", task: p.task, posted: { by: `link:${o.device}`, ...(p.posted.name ? { name: p.posted.name } : {}), at: p.posted.at }, state: "open", runs: 0,
		from: { ...(p.give&&{give:p.give,round:1}),team: o.team, device: o.device, label: o.label, pushId: o.pushId, at: o.now, ...(p.worker ? { worker: p.worker } : {}), ...(p.ask ? { ask: p.ask } : {}) }, history: [{ at: o.now, what: "received", by: o.label }] };
}
const pushedHere = (it: Item | undefined, m: { pushId: string }, from: string) => it?.from !== undefined && it.from.pushId === m.pushId && it.from.device === from;
/** A message at the target from `from`: a confirm lets the item be offered; a cancel drops the copy, before its confirm or after it (its home dropped it, B2 of docs/specs/2026-12-11-work-store.md), keeping the claim so its holder is told. */
export function targetTake(it: Item | undefined, m: PoolWire, from: string, now: number): { item?: Item; confirmed?: true } {
	if (!pushedHere(it, m, from)) return {};
	if (m.op === "confirm" && it!.from!.confirmed === undefined) return { item: { ...it!, from: { ...it!.from!, confirmed: now }, history: withHistory(it!, { at: now, what: "confirmed", by: it!.from!.label }) }, confirmed: true };
	if(m.op==='cancel'&&it!.from!.give&&(it!.state==='open'||it!.state==='claimed'))return {item:{...it!,state:'dropped',claim:undefined,from:{...it!.from!,ending:'its home withdrew the give',recipient:it!.claim?.by,reported:now},history:withHistory(it!,{at:now,what:'dropped',by:it!.from!.label,why:'its home took it back'})}};
	if (m.op === "cancel" && (it!.state === "open" || (it!.from!.confirmed !== undefined && it!.state === "claimed"))) return { item: { ...it!, state: "dropped", history: withHistory(it!, { at: now, what: "dropped", by: it!.from!.label, why: "its home took it back" }) } };
	return {};
}
