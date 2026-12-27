import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { dec, enc, str } from "../src/link/canon.ts";
import {poolSink} from '../src/server/poolwire.ts';
import {queueDrain,nightHead,nightState,sendSelf} from '../src/server/boxnight.ts';
import {reserveTicket} from '../src/pool/tickets.ts';
import { LinkHolder } from "../src/link/holder.ts";
import { CAPS_FEATURES } from "../src/link/holdertypes.ts";
import { decodePlaintext, encodePlaintext, LIMITS } from "../src/link/kinds.ts";
import { decodePool, encodePool, homeTake, POOL_CAP, PUSH_ACK_MS, pushed, type PoolWire, receivedItem, revertDue, reverted, targetTake } from "../src/link/pool.ts";
import { addEntry, createEntry, type RosterEntry } from "../src/link/roster.ts";
import { LinkStore } from "../src/link/store.ts";
import { createPoolLink, pushItem } from "../src/pool/away.ts";
import { claimable, type Item, pickOffer, type PoolMain } from "../src/pool/rule.ts";
import { postItem, readItem, poolKey } from "../src/pool/store.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { until } from "./link/fakes.ts";
import { clientFor, netOf, TEAM_HEX, writeDevice, writeTeam } from "./link/holder-world.ts";
import { DEVICES, det, LABELS, TEAM, teamKey, view } from "./link/scenario.ts";
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;

// Phase C of the work pool, C1 (docs/specs/2026-12-02-todo-pool.md §8, Phase C): the link messages that move an item from its home to a teammate's device. The home pushes it and marks it `sending`; the
// target stores it and acks; the home writes `sent` and confirms; only then may the target offer it. Without an ack in 10 minutes the home takes it back, and a late ack gets a cancel; a `sent` item never
// reverts. The messages ride the queued `tower` kind as its seventh field (no relay change), and go only while every teammate lists `pool.v1`.

const NOW = 1_764_633_600_000, MIN = 60_000, PUSH = "00112233445566778899aabbccddeeff", OTHER = "ffeeddccbbaa99887766554433221100";
const { alice, dave, eve } = DEVICES;
const item = (o: Partial<Item> = {}): Item => ({ v: 1, id: "p_aaaaaaaaaa", project: "/r/app", kind: "once", task: { subject: "Port the parser", points: 2, metadata: { ticket: "MP-123" } }, posted: { by: "session:s0", name: "api work", at: NOW - 12 * MIN }, state: "open", runs: 0, history: [], ...o });
const box = { team: TEAM_HEX, device: dave.id, label: "ci-box" };
const main = (o: Partial<PoolMain> = {}): PoolMain => ({ session: "m1", name: "db work", kind: "coordinator", tabMain: true, paneStatus: "idle", brokerIdle: true, doing: 0, ready: 0, runs: 0, covers: () => true, fits: () => true, offers: () => true, idleSince: NOW - 20 * MIN, ...o });

test("a pool message is the tower's seventh field: it round trips, with the fifth and sixth fields empty, and an old six-field tower still decodes", () => {
	const m: PoolWire = { op: "push", pushId: PUSH, item: "p_aaaaaaaaaa", push: { repo: "app", task: { subject: "Port the parser", points: 2 }, posted: { name: "api work", at: NOW }, worker: { branch: "feat/parser" } } };
	const plain = encodePlaintext("tower", { fromWorkspace: "", toWorkspace: "", replyExpected: false, text: "", pool: m });
	assert.equal(dec(plain).length, 7);
	assert.deepEqual(decodePlaintext("tower", plain)?.pool, m);
	assert.equal(decodePlaintext("tower", plain)?.wait, undefined, "an empty sixth field beside a seventh is no wait");
	assert.equal(decodePlaintext("tower", plain)?.awaitsReply, undefined);
	for (const op of ["ack", "confirm", "cancel"] as const) assert.deepEqual(decodePool(encodePool({ op, pushId: PUSH, item: "p_aaaaaaaaaa" })), { op, pushId: PUSH, item: "p_aaaaaaaaaa" });
	assert.deepEqual(decodePool(encodePool({ op: "refuse", pushId: PUSH, item: "p_aaaaaaaaaa", why: "no\nroom" })), { op: "refuse", pushId: PUSH, item: "p_aaaaaaaaaa", why: "no room" });
	const old = encodePlaintext("tower", { fromWorkspace: "w", toWorkspace: "", replyExpected: true, text: "hi" });
	assert.equal(decodePlaintext("tower", old)?.pool, undefined);
	assert.throws(() => decodePool(enc(str("steal"), str(PUSH), str("p_aaaaaaaaaa"), str(""))), /op this build does not know/);
	assert.throws(() => decodePool(enc(str("ack"), str(PUSH.toUpperCase()), str("p_aaaaaaaaaa"), str(""))), /push id is 32 lowercase hex/);
	assert.throws(() => decodePool(enc(str("ack"), str(PUSH), str("../etc"), str(""))), /item id is p_/);
	assert.throws(() => decodePool(enc(str("push"), str(PUSH), str("p_aaaaaaaaaa"), str(JSON.stringify({ repo: "../x", task: { subject: "s" }, posted: { at: 1 } })))), /one folder name/);
	assert.throws(() => decodePool(enc(str("push"), str(PUSH), str("p_aaaaaaaaaa"), str("{"))), /body is JSON/);
	assert.ok(CAPS_FEATURES.includes(POOL_CAP) && CAPS_FEATURES.length <= LIMITS.capsFeatures);
});

test("a push's task passes a post's check: bad points, a non-text field or a bad metadata is refused, and the uid and the cleaned evidence come over", async () => {
	const { homeRefusal } = await import("../src/pool/place.ts");
	const proj = join(mkdtempSync(join(tmpdir(), "psb-linkpool-")), "app");
	mkdirSync(proj);
	const raw = (task: Record<string, unknown>) => enc(str("push"), str(PUSH), str("p_aaaaaaaaaa"), str(JSON.stringify({ repo: "app", task, posted: { at: NOW } })));
	assert.throws(() => decodePool(raw({ subject: "s", points: -3 })), /points is a number from 0 to 10/);
	assert.throws(() => decodePool(raw({ subject: "s", points: 11 })), /points is a number from 0 to 10/);
	assert.throws(() => decodePool(raw({ subject: "s", description: 5 })), /description has to be text/);
	assert.throws(() => decodePool(raw({ subject: "s", metadata: ["x"] })), /metadata has to be an object/);
	const evidence = Array.from({ length: 7 }, (_, i) => ({ command: `npm test\n-- ${i}`, result: "pass", at: "2026-12-02T10:00:00Z", sha: "c986d17a" }));
	const got = decodePool(raw({ uid: "t_6lzdgomikq", subject: "  Port the parser ", points: 2, graph: "x", evidence, metadata: { ticket: "MP-123" } }));
	assert.ok(got.op === "push");
	assert.deepEqual(got.push.task, { uid: "t_6lzdgomikq", subject: "Port the parser", points: 2, metadata: { ticket: "MP-123" }, evidence: evidence.slice(-5).map((e) => ({ ...e, command: e.command.replace("\n", " ") })) });
	assert.match(homeRefusal({ attended: true, self: alice.id, target: { team: TEAM_HEX, device: dave.id, label: "ci-box", short: "dddddd", attended: false, poolOk: true }, item: item({ project: proj, task: { subject: "s", points: -1 } }), teamProject: dirname(proj) }) ?? "", /points is a number from 0 to 10/, "the home refuses it before anything goes");
	rmSync(dirname(proj), { recursive: true, force: true });
});

test("a push whose item id is already in any pool here is refused, unless it is the same push from the same device", async () => {
	const { putItem } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "psb-linkpool-")), state = join(dir, "state"), bound = join(dir, "projects");
	for (const r of ["app", "web"]) mkdirSync(join(bound, r), { recursive: true });
	const sink = createPoolLink({ stateDir: state, now: () => NOW, log: () => {}, project: () => bound });
	const push = (id: string, pushId: string, from = alice.id): PoolWire[] => sink.take({ team: TEAM_HEX, from, fromLabel: "alice-mac", fromAttended: true, level: "dispatch", message: { op: "push", pushId, item: id, push: { repo: "app", task: { subject: "Port the parser" }, posted: { at: NOW } } } });
	putItem(state, poolKey(join(bound, "web")).project, "p_wwwwwwwwww", () => item({ id: "p_wwwwwwwwww", project: poolKey(join(bound, "web")).project }));
	assert.equal(push("p_wwwwwwwwww", PUSH)[0]?.op, "refuse", "an item of another pool here");
	assert.equal(readItem(state, poolKey(join(bound, "app")).key, "p_wwwwwwwwww"), undefined, "no second copy under that id");
	assert.equal(push("p_bbbbbbbbbb", PUSH, eve.id)[0]?.op, "ack");
	assert.equal(push("p_bbbbbbbbbb", OTHER)[0]?.op, "refuse", "another device's item");
	assert.equal(readItem(state, poolKey(join(bound, "app")).key, "p_bbbbbbbbbb")?.from?.device, eve.id, "kept as it was");
	assert.equal(push("p_bbbbbbbbbb", PUSH, eve.id)[0]?.op, "ack", "the same push from the same device is acked again");
	rmSync(dir, { recursive: true, force: true });
});

test("push, ack and confirm: the home goes sending then sent; the target offers the item only after the confirm", () => {
	const home = pushed(item(), { ...box, pushId: PUSH, now: NOW });
	assert.equal(home.state, "sending");
	assert.deepEqual([home.away?.device, home.away?.pushId, home.away?.at], [dave.id, PUSH, NOW]);
	const there = receivedItem({ repo: "app", task: item().task, posted: { name: "api work", at: NOW } }, { item: "p_aaaaaaaaaa", pushId: PUSH, team: TEAM_HEX, device: alice.id, label: "alice-mac", project: "/box/app", now: NOW });
	assert.deepEqual([there.state, there.project, there.from?.device, there.from?.confirmed], ["open", "/box/app", alice.id, undefined]);
	assert.equal(claimable(there, [there], NOW, undefined, none), false, "no offer before the confirm");
	assert.deepEqual(pickOffer([there], [main()], NOW, {}, none), []);
	const acked = homeTake(home, { op: "ack", pushId: PUSH, item: home.id }, dave.id, NOW + MIN);
	assert.equal(acked.item?.state, "sent");
	assert.deepEqual(acked.reply, { op: "confirm", pushId: PUSH, item: home.id });
	assert.equal(homeTake(home, { op: "ack", pushId: PUSH, item: home.id }, eve.id, NOW + MIN).item, undefined, "an ack from a device the item was not pushed to changes nothing");
	const confirmed = targetTake(there, { op: "confirm", pushId: PUSH, item: there.id }, alice.id, NOW + MIN);
	assert.equal(confirmed.confirmed, true);
	assert.equal(confirmed.item?.from?.confirmed, NOW + MIN);
	assert.equal(targetTake(there, { op: "confirm", pushId: PUSH, item: there.id }, eve.id, NOW + MIN).item, undefined, "a confirm from another device changes nothing");
	assert.equal(claimable(confirmed.item!, [confirmed.item!], NOW + MIN, undefined, none), true);
	assert.deepEqual(pickOffer([confirmed.item!], [main()], NOW + MIN, {}, none).map((o) => o.item.id), [there.id]);
});

test("the home takes the item back after 10 minutes without an ack; a late ack gets a cancel, and the cancel drops the target's copy", () => {
	const home = pushed(item(), { ...box, pushId: PUSH, now: NOW });
	assert.equal(revertDue(home, NOW + PUSH_ACK_MS - 1), false);
	assert.equal(revertDue(home, NOW + PUSH_ACK_MS), true);
	const back = reverted(home, NOW + PUSH_ACK_MS);
	assert.deepEqual([back.state, back.away], ["open", undefined]);
	assert.match(back.history.at(-1)?.why ?? "", /no ack/);
	const late = homeTake(back, { op: "ack", pushId: PUSH, item: back.id }, dave.id, NOW + PUSH_ACK_MS + MIN);
	assert.equal(late.item, undefined, "the late ack changes nothing at home");
	assert.deepEqual(late.reply, { op: "cancel", pushId: PUSH, item: back.id });
	const again = pushed(back, { ...box, pushId: OTHER, now: NOW + PUSH_ACK_MS + MIN });
	assert.deepEqual(homeTake(again, { op: "ack", pushId: PUSH, item: back.id }, dave.id, NOW + PUSH_ACK_MS + 2 * MIN).reply, { op: "cancel", pushId: PUSH, item: back.id }, "an ack of an earlier push is cancelled even while a new one is out");
	const there = receivedItem({ repo: "app", task: item().task, posted: { at: NOW } }, { item: "p_aaaaaaaaaa", pushId: PUSH, team: TEAM_HEX, device: alice.id, label: "alice-mac", project: "/box/app", now: NOW });
	assert.equal(targetTake(there, { op: "cancel", pushId: PUSH, item: there.id }, alice.id, NOW).item?.state, "dropped");
	assert.equal(targetTake(there, { op: "cancel", pushId: OTHER, item: there.id }, alice.id, NOW).item, undefined, "a cancel of another push leaves it");
});

test("a sent item never reverts, however long its box stays quiet", () => {
	const sent = homeTake(pushed(item(), { ...box, pushId: PUSH, now: NOW }), { op: "ack", pushId: PUSH, item: "p_aaaaaaaaaa" }, dave.id, NOW + MIN).item!;
	for (const later of [PUSH_ACK_MS, 24 * 60 * MIN, 30 * 24 * 60 * MIN]) assert.equal(revertDue(sent, NOW + later), false);
	assert.deepEqual(homeTake(sent, { op: "ack", pushId: PUSH, item: sent.id }, dave.id, NOW + 2 * MIN).reply, { op: "confirm", pushId: PUSH, item: sent.id }, "a repeated ack is confirmed again");
});

// ---- the holders: the kind goes only while every teammate lists pool.v1 ---------------------------------------------------------------------------------------

let root = "", relay: FakeRelay;
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "psb-link-pool-"));
	relay = new FakeRelay();
});
afterEach(async () => {
	for (const stop of cleanup.splice(0)) await stop();
	rmSync(root, { recursive: true, force: true });
});
const entries: RosterEntry[] = (() => {
	const log: RosterEntry[] = [createEntry({ team: TEAM, founder: alice, label: LABELS.alice, teamKey: teamKey(1), ...det("create") })];
	for (const who of ["dave", "eve"] as const) log.push(addEntry({ state: view(log), signer: alice, record: DEVICES[who], label: LABELS[who], attended: false, ...det(`add-${who}`) }));
	return log;
})();
function rig(who: "alice" | "dave" | "eve", o: { pool?: boolean; share?: 'presence'|'status'; gives?:boolean;night?:boolean } = {}) {
	const keys = DEVICES[who], dir = join(root, who, "link"), project = join(root, `${who}-projects`), stateDir = join(root, who, "state");
	mkdirSync(join(project, "app"), { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	const store = new LinkStore(dir, { alive: () => true });
	store.ensure();
	if(!o.night||!store.teamIds().includes(TEAM_HEX)){
		writeDevice(store, keys, LABELS[who]);
		writeTeam(store, entries, keys);
	}
	const sink = createPoolLink({ stateDir, now: () => Date.now(), log: () => {}, project: () => project, giveAllowed:m=>o.gives===true&&m.from===alice.id });
	const holder:LinkHolder = new LinkHolder({
		runsOn: () => true, store, isHolder: () => true, attended: () => who === "alice", net: async () => netOf([[`tower-${who}`, `w-${who}`, `label-${who}`, project]]), relay: clientFor(relay),
		config: () => ({ ...(o.night&&who!=='alice'&&{delegate:{device:alice.id}}),teams: new Map([[TEAM_HEX, { project, share: o.share??'status' as const, name: "moldplan" }]]), trust: new Map([[alice.id, "dispatch" as const],...(o.night?[[dave.id,'dispatch'],[eve.id,'dispatch']] as [string,'dispatch'][]:[])]), problems: [] }),
		boardDir:join(stateDir,'board'),boardMinMs:10,offer: () => {}, notify: () => {}, backoff: () => 5, drainMs: 20, presenceMs: 60_000, postWaitMs: 2000, capsMs: 3600_000, capsMinMs: 5,
		...(o.pool !== false ? { pool: o.night?poolSink({stateDir,attended:()=>who==='alice',now:Date.now,holder:()=>holder,log(){}}):sink } : {}),
		...(o.gives&&{waits:{take:async()=>true} as never}),
	});
	cleanup.push(() => holder.stop());
	return { holder, stateDir, project };
}

test('the delegate drains just the named box over the real holder and receives the release receipt',async()=>{
 relay.addTeam(TEAM,[alice.id,dave.id,eve.id],entries);
 const opts={gives:true,night:true},a=rig('alice',opts),b=rig('dave',opts),e=rig('eve',opts);
 await Promise.all([a.holder.start(),b.holder.start(),e.holder.start()]);
 await until(()=>[a,b].every((p,i)=>p.holder.capsFor(TEAM_HEX,i?alice.id:dave.id).includes('report.v1')),5000,'report caps');
 const ask=(value:string)=>queueDrain(a.stateDir,TEAM_HEX,dave.id,value,Date.now(),(...args)=>a.holder.sendPool(...args));
 const got=()=>nightState(a.stateDir).rules?.some(r=>r.got)===true;
 const untilAt=await ask('1h');await until(got,5000,'drain confirmed');assert.equal(nightState(b.stateDir).drain?.until,untilAt);assert.equal(nightState(e.stateDir).drain,undefined);
 await ask('now');await until(got,5000,'drain ended');assert.equal(nightState(b.stateDir).drain?.until,0);
});
test('a real link queues an own claim over a duty restart; the desk checks it before claiming',async()=>{
 relay.addTeam(TEAM,[alice.id,dave.id,eve.id],entries);
 const opts={gives:true,night:true},a=rig('alice',opts),b=rig('dave',opts),e=rig('eve',opts);
 await Promise.all([a.holder.start(),b.holder.start(),e.holder.start()]);
 await until(()=>[a,b].every((peer,i)=>[i?alice:dave,eve].every(device=>peer.holder.capsFor(TEAM_HEX,device.id).includes('report.v1'))),5000,'report caps');
 await a.holder.sendPool(TEAM_HEX,dave.id,{...nightHead(),op:'rule',text:'docs only',at:1});
 await until(()=>nightState(b.stateDir).rule?.text==='docs only',5000,'rule on box');
 await until(()=>e.holder.boxPeers(TEAM_HEX).includes(dave.id),5000,'trusted peer');
 await a.holder.stop();const claim=sendSelf(b.stateDir,TEAM_HEX,alice.id,'a'.repeat(16),'DEMO-7',Date.now(),(...args)=>b.holder.sendPool(...args),false,b.holder.boxPeers(TEAM_HEX),'main',dave.id);
 await until(()=>nightState(e.stateDir).received.length===1,5000,'peer sees claim before work');
 assert.match((reserveTicket(e.stateDir,{session:'main',cwd:e.project,ticket:'demo-7',now:Date.now()}) as {refusal:string}).refusal,/already claimed/);
 const next=rig('alice',opts);await next.holder.start();
 await until(()=>nightState(next.stateDir).received.length===1,5000,'claim replayed');
 assert.match((reserveTicket(next.stateDir,{session:'main',cwd:next.project,ticket:'DEMO-7',now:Date.now()}) as {refusal:string}).refusal,/already claimed/);
 await until(()=>nightState(b.stateDir).sent.length===2&&nightState(b.stateDir).sent.every(r=>r.got),5000,'both receipts stop retries');assert.equal(await claim,true);
});
test('a sleeping duty holder receives the finish from the relay after restarting',async()=>{
 relay.addTeam(TEAM,[alice.id,dave.id,eve.id],entries);
 const a=rig('alice',{gives:true}),box=rig('dave',{gives:true}),other=rig('eve',{gives:true});
 await Promise.all([a.holder.start(),box.holder.start(),other.holder.start()]);
 await until(()=>[a,box].every((peer,i)=>[i?alice:dave,eve].every(device=>peer.holder.capsFor(TEAM_HEX,device.id).includes('report.v1'))),5000,'report caps');
 const project=join(a.project,'app'),key=poolKey(project).key,posted=postItem(a.stateDir,{project,by:'session:duty',task:{subject:'Review'},now:Date.now(),device:{to:'box',give:{to:'alpha',brief:'check'}}});
 await pushItem({stateDir:a.stateDir,key,id:posted.id,target:{team:TEAM_HEX,device:dave.id,label:'box'},now:Date.now(),send:(...args)=>a.holder.sendPool(...args)});
 await until(()=>readItem(a.stateDir,key,posted.id)?.state==='sent',5000,'give accepted');
 const pushId=readItem(a.stateDir,key,posted.id)!.away!.pushId;
 await a.holder.stop();await box.holder.sendPool(TEAM_HEX,alice.id,{op:'finished',round:1,item:posted.id,pushId,report:{branch:'test',sha:'none',review:'ok',open:'',results:'passed'}});
 assert.equal(readItem(a.stateDir,key,posted.id)?.away?.finished,undefined);
 const next=rig('alice',{gives:true});await next.holder.start();await until(()=>readItem(next.stateDir,key,posted.id)?.away?.finished?.results==='passed',5000,'replayed finish');
});
test('a presence team with a pool sink sends no pool fields',async()=>{
 relay.addTeam(TEAM,[alice.id,dave.id,eve.id],entries);const a=rig('alice'),policy={share:'status' as 'presence'|'status'},d=rig('dave',policy),e=rig('eve');
 postItem(d.stateDir,{project:d.project,by:'boss',now:1,task:{subject:'Private'}});await Promise.all([a.holder.start(),d.holder.start(),e.holder.start()]);
 const board=()=>{const r=a.holder.boards({});return r.ok && r.boards.find(b=>b.device.id===dave.id);};await until(()=>JSON.stringify(board())?.includes('Private')===true,5000,'dispatch received status');
 policy.share='presence';await until(()=>!JSON.stringify(board()).includes('Private'),5000,'presence clears the previous pool report');assert.ok(!JSON.stringify(board()).includes('"count":1'));
});
test('list headlines and counts go to separate addressee sets in one team',async()=>{
 relay.addTeam(TEAM,[alice.id,dave.id,eve.id],entries); const a=rig('alice'), d=rig('dave'), e=rig('eve');
 postItem(d.stateDir,{project:join(d.project,'app'),by:'boss',now:1,task:{subject:'Private headline'}});
 await Promise.all([a.holder.start(),d.holder.start(),e.holder.start()]);
 const report=(peer:typeof a)=>{const r=peer.holder.boards({});return r.ok?r.boards.find(b=>b.device.id===dave.id)?.poolList:undefined;};
 await until(()=>JSON.stringify(report(a))?.includes('Private headline')===true && JSON.stringify(report(e))==='{"count":1}',5000,'one headline and one count');
 assert.equal(JSON.stringify(report(e)).includes('Private headline'),false);
});
test("a holder with a pool sink lists pool.v1; the push goes only while every teammate lists it, and then push, ack and confirm cross the relay", async () => {
	relay.addTeam(TEAM, [alice.id, dave.id, eve.id], entries);
	const a = rig("alice"), d = rig("dave"), e = rig("eve", { pool: false });
	await Promise.all([a.holder.start(), d.holder.start(), e.holder.start()]);
	await until(() => a.holder.capsFor(TEAM_HEX, dave.id).includes(POOL_CAP) && a.holder.capsFor(TEAM_HEX, eve.id).length > 0, 3000, "the teammates' caps");
	assert.ok(!a.holder.capsFor(TEAM_HEX, eve.id).includes(POOL_CAP), "eve's holder has no pool sink, so it lists no pool.v1");
	const posted = postItem(a.stateDir, { project: join(a.project, "app"), task: { subject: "Port the parser", points: 2 }, by: "session:s0", name: "api work", now: Date.now() });
	const { key } = poolKey(join(a.project, "app"));
	await assert.rejects(pushItem({ stateDir: a.stateDir, key, id: posted.id, target: { team: TEAM_HEX, device: dave.id, label: "ci-box" }, now: Date.now(), send: (team, device, m) => a.holder.sendPool(team, device, m) }), /eve-pc.*pool\.v1|pool\.v1.*eve-pc/);
	assert.equal(readItem(a.stateDir, key, posted.id)?.state, "open", "a push that could not go leaves the item open at home");
	await e.holder.stop();
	const e2 = rig("eve");
	await e2.holder.start();
	await until(() => a.holder.capsFor(TEAM_HEX, eve.id).includes(POOL_CAP), 3000, "eve's new caps");
	await pushItem({ stateDir: a.stateDir, key, id: posted.id, target: { team: TEAM_HEX, device: dave.id, label: "ci-box" }, now: Date.now(), send: (team, device, m) => a.holder.sendPool(team, device, m) });
	await until(() => readItem(a.stateDir, key, posted.id)?.state === "sent", 3000, "sent at home");
	const there = poolKey(join(d.project, "app")).key;
	await until(() => readItem(d.stateDir, there, posted.id)?.from?.confirmed !== undefined, 3000, "confirmed on the box");
	const got = readItem(d.stateDir, there, posted.id)!;
	assert.deepEqual([got.state, got.project, got.task.subject, got.from?.device], ["open", poolKey(join(d.project, "app")).project, "Port the parser", alice.id]);
	assert.equal(readItem(e2.stateDir, poolKey(join(e2.project, "app")).key, posted.id), undefined, "the push went to dave alone");
});

test("a cancel of a confirmed item drops it on the target and tells its holder there (B2 of docs/specs/2026-12-11-work-store.md)", async () => {
	const { claimItem } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "psb-linkpool-cancel-")), state = join(dir, "state"), bound = join(dir, "projects"), told: { to: string; text: string }[] = [];
	mkdirSync(join(bound, "app"), { recursive: true });
	const sink = createPoolLink({ stateDir: state, now: () => NOW, log: () => {}, project: () => bound, tell: (to, text) => void told.push({ to, text }) });
	const from = { team: TEAM_HEX, from: alice.id, fromLabel: "alice-mac", fromAttended: true, level: "dispatch" };
	assert.equal(sink.take({ ...from, message: { op: "push", pushId: PUSH, item: "p_cccccccccc", push: { repo: "app", task: { subject: "Port the parser" }, posted: { at: NOW } } } })[0]?.op, "ack");
	sink.take({ ...from, message: { op: "confirm", pushId: PUSH, item: "p_cccccccccc" } });
	const key = poolKey(join(bound, "app")).key;
	assert.ok(!("refusal" in claimItem(state, key, "p_cccccccccc", { by: "main-there", now: NOW, checkReceived: () => undefined })));
	sink.take({ ...from, message: { op: "cancel", pushId: PUSH, item: "p_cccccccccc" } });
	const it = readItem(state, key, "p_cccccccccc")!;
	assert.deepEqual([it.state, it.claim, it.history.at(-1)?.why], ["dropped", undefined, "its home took it back"]);
	assert.equal(told.length, 1);
	assert.equal(told[0]!.to, "main-there");
	assert.match(told[0]!.text, /^pool_dropped: pool item p_cccccccccc/);
	rmSync(dir, { recursive: true, force: true });
});

test("RV-F009: a push of an item whose copy ended here and was archived is refused with the reason, not thrown", async () => {
	const { claimItem, finishItem, purgeItems } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "psb-linkpool-ended-")), state = join(dir, "state"), bound = join(dir, "projects");
	mkdirSync(join(bound, "app"), { recursive: true });
	const sink = createPoolLink({ stateDir: state, now: () => NOW, log: () => {}, project: () => bound });
	const from = { team: TEAM_HEX, from: alice.id, fromLabel: "alice-mac", fromAttended: true, level: "dispatch" };
	const push = (pushId: string) => sink.take({ ...from, message: { op: "push", pushId, item: "p_dddddddddd", push: { repo: "app", task: { subject: "Port the parser" }, posted: { at: NOW } } } });
	assert.equal(push(PUSH)[0]?.op, "ack");
	sink.take({ ...from, message: { op: "confirm", pushId: PUSH, item: "p_dddddddddd" } });
	const key = poolKey(join(bound, "app")).key, got = claimItem(state, key, "p_dddddddddd", { by: "main-there", now: NOW, checkReceived: () => undefined });
	assert.ok(!("refusal" in got));
	finishItem(state, key, "p_dddddddddd", { n: got.n, now: NOW });
	purgeItems(state, NOW + 8 * 86_400_000);
	const again = push(OTHER)[0];
	assert.equal(again?.op, "refuse");
	assert.match(again?.op === "refuse" ? again.why : "", /ended here/);
	rmSync(dir, { recursive: true, force: true });
});

test("RV-F011: the holder of a copy a cancel dropped is marked told in the write that drops it", async () => {
	const { claimItem } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "psb-linkpool-told-")), state = join(dir, "state"), bound = join(dir, "projects");
	mkdirSync(join(bound, "app"), { recursive: true });
	const sink = createPoolLink({ stateDir: state, now: () => NOW, log: () => {}, project: () => bound, tell: () => { throw new Error("the broker is down"); } });
	const from = { team: TEAM_HEX, from: alice.id, fromLabel: "alice-mac", fromAttended: true, level: "dispatch" };
	sink.take({ ...from, message: { op: "push", pushId: PUSH, item: "p_eeeeeeeeee", push: { repo: "app", task: { subject: "Port the parser" }, posted: { at: NOW } } } });
	sink.take({ ...from, message: { op: "confirm", pushId: PUSH, item: "p_eeeeeeeeee" } });
	const key = poolKey(join(bound, "app")).key;
	assert.ok(!("refusal" in claimItem(state, key, "p_eeeeeeeeee", { by: "main-there", now: NOW, checkReceived: () => undefined })));
	assert.throws(() => sink.take({ ...from, message: { op: "cancel", pushId: PUSH, item: "p_eeeeeeeeee" } }), /broker is down/);
	const it = readItem(state, key, "p_eeeeeeeeee")!;
	assert.deepEqual([it.state, it.claim?.by, it.dropTold], ["dropped", "main-there", NOW], "the look will not tell it again");
	rmSync(dir, { recursive: true, force: true });
});
