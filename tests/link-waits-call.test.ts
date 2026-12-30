import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldsOf, stamp } from "../src/header.ts";
import { callTowerTool } from "../src/link/waitcall.ts";

// A main's side of a link wait (docs/specs/2026-11-21-box-mac-waits.md §2.1, §2.4): `call_tower` `waitsOn` is refused unless the call is blocked and the device resolves, and its header carries `waits-on=` with the owner and what the tower
// run's forward reads; `linkWait` asks the router first, so a refusal sends nothing to the tower. The wake's header names the device without `verified=`.

type Body = (p: Record<string, unknown>) => Promise<{ text: string; details?: unknown }>;
function rig(answers: Record<string, (op: Record<string, unknown>) => Record<string, unknown>> = {}, delegate?: string) {
	const calls: { message: string; why?: string; extra?: unknown }[] = [], ops: Record<string, unknown>[] = [];
	let body: Body | undefined;
	callTowerTool(((_name: string, _d: string, _p: unknown, b: Body) => void (body = b)) as never, false,
		(async (message: string, _ws: string | undefined, _reply: boolean, why?: string, extra?: unknown) => (calls.push({ message, ...(why ? { why } : {}), ...(extra ? { extra } : {}) }), { text: "Sent to the tower of Alpha.", details: { towerId: "sb-tower-wa" } })) as never,
		{ reportTo: () => delegate, waitOp: async (op: Record<string, unknown>) => { ops.push(op); const a = answers[String(op.op)]?.(op); if (!a || a.ok === false) throw Object.assign(new Error(String(a?.error ?? "refused")),{code:a?.code}); return a; } });
	return { calls, ops, call: (p: Record<string, unknown>) => body!(p) };
}
test('a delegated main sends blocked, approval and controller waits through the router without a tower run', async () => {
	const r = rig({ 'device-resolve': () => MAC, 'standing-send': () => ({ok:true,text:'wait:abcdef123456'}) }, 'ibzkd5ijmtravej475kmrykvye');
	for (const extra of [{}, {standing:{device:'mac'}}, {waitsOn:{device:'mac',what:'next'}}, {boss:{question:'Which one?'}}]) {
		assert.match((await r.call({message:'need help', why:'blocked', ...extra})).text, /wait:abcdef123456/);
	}
	assert.equal(r.calls.length,0);
	assert.deepEqual(r.ops.filter(o => o.op === 'standing-send').map(o => o.kind), ['question','question','question','approval']);
});
test('a pre-send refusal records blocked locally; uncertain delivery never duplicates', async () => {
	const r = rig({'standing-send':()=>({ok:false,error:'No link holder is running'})},'controller');
	assert.match((await r.call({why:'blocked',message:'help'})).text,/No link holder/); assert.equal(r.calls.length,1);
	const denied=rig({'standing-send':()=>({ok:false,error:'relay refused',code:'not_sent'})},'controller');
	assert.match((await denied.call({why:'blocked',message:'help'})).text,/relay refused/);assert.equal(denied.calls.length,1);
	const u=rig({'standing-send':()=>({ok:false,error:'Delivery is uncertain'})},'controller');
	await assert.rejects(u.call({why:'blocked',message:'help'}),/uncertain/); assert.equal(u.calls.length,0);
});
const MAC = { ok: true, id: "ibzkd5ijmtravej475kmrykvye", short: "ibzkd5", label: "mac", team: "t1" };

test("waitsOn goes with why blocked and a what; the device resolves before anything is sent, and the header carries waits-on, waits-owner, and waits-what", async () => {
	const r = rig({ "device-resolve": (op) => (op.device === "mac" ? MAC : { ok: false, error: "No device is named nope" }) });
	await assert.rejects(r.call({ message: "m", why: "milestone", waitsOn: { device: "mac", what: "merge" } }), /waitsOn goes with why blocked/);
	await assert.rejects(r.call({ message: "m", why: "blocked", waitsOn: { device: "mac" } }), /waitsOn\.what is required/);
	await assert.rejects(r.call({ message: "m", why: "blocked", waitsOn: { device: "nope", what: "merge" } }), /No device is named nope/);
	assert.equal(r.calls.length, 0, "nothing went to the tower");
	const done = await r.call({ message: "the box main is blocked on the Mac", why: "blocked", waitsOn: { device: "mac", owner: "work-on", what: "merge approval-api !13\nnow" } });
	assert.match(done.text, /It waits on mac \(ibzkd5\)/);
	// `raise` lets the server refuse an opened main's wait on a device other than its opener (0.81.3, allywait.ts `raiserRefusal`).
	assert.equal(r.ops.filter((op) => op.op === "device-resolve").at(-1)?.raise, true);
	const extra = r.calls[0]!.extra as { waitsOn: { short: string; owner: string; what: string } };
	assert.deepEqual(extra.waitsOn, { short: "ibzkd5", owner: "work-on", what: "merge approval-api !13 now" });
	const line = stamp({ from: { id: "s1", name: "box main", role: "main", workspace: "MP" }, kind: "call_tower", scope: "tower", to: [], reply: true, why: "blocked", ...extra }, "text");
	const f = fieldsOf(line)!;
	assert.deepEqual([f["waits-on"], f["waits-owner"], f["waits-what"]], ["ibzkd5", "work-on", "merge approval-api !13 now"]);
});

test("waitsOn cancel goes with why milestone and withdraws the open wait; linkWait asks the router first and a refusal sends nothing", async () => {
	const r = rig({ "device-resolve": () => MAC, "wait-cancel": () => ({ ok: true, text: "Withdrew 1 open wait to mac; it is told." }), "wait-act": (op) => (op.id === "L3" ? { ok: true, text: "L3 is done." } : { ok: false, error: "No link wait L9 waits on this workspace" }) });
	const cancelled = await r.call({ message: "no longer needed", why: "milestone", waitsOn: { device: "mac", cancel: true } });
	assert.match(cancelled.text, /^Withdrew 1 open wait to mac/);
	assert.match(fieldsOf(stamp({ from: { id: "s", name: "n", role: "main" }, kind: "call_tower", scope: "tower", to: [], reply: false, ...(r.calls[0]!.extra as object) }, "x"))!["waits-cancel"]!, /^yes$/);
	await assert.rejects(r.call({ message: "x", why: "milestone", linkWait: { id: "L9", state: "done" } }), /No link wait L9/);
	assert.equal(r.calls.length, 1, "the refusal sent nothing to the tower");
	const done = await r.call({ message: "merged as 4d2a1f", why: "milestone", linkWait: { id: "L3", state: "done" } });
	assert.match(done.text, /^L3 is done\. Sent to the tower/);
	assert.deepEqual(r.ops.at(-1), { op: "wait-act", id: "L3", state: "done", message: "merged as 4d2a1f" });
	assert.deepEqual(r.calls.at(-1)!.extra, { wait: "L3" });
});

test("the tower hears of an answer as a milestone, whatever why it was given with; only an escalation is blocked", async () => {
	const r = rig({ "wait-act": () => ({ ok: true, text: "Done." }) });
	for (const state of ["taken", "note", "done", "declined"]) for (const why of ["blocked", "shared"]) await r.call({ message: "x", why, linkWait: { id: "L3", state } });
	assert.deepEqual([...new Set(r.calls.map((c) => c.why))], ["milestone"]);
	await r.call({ message: "ask him", why: "blocked", linkWait: { id: "L3", state: "escalated" } });
	assert.equal(r.calls.at(-1)!.why, "blocked");
});

test("an empty message closes a wait and sends the tower no empty word", async () => {
	const r = rig({ "wait-act": () => ({ ok: true, text: "L3 is closed; the device expects nothing back." }) });
	assert.equal((await r.call({ message: "", why: "milestone", linkWait: { id: "L3", state: "done" } })).text, "L3 is closed; the device expects nothing back.");
	assert.deepEqual([r.ops, r.calls], [[{ op: "wait-act", id: "L3", state: "done", message: "" }], []]);
});

test("a failed local tower heads-up cannot turn an accepted wait answer into a failed call", async () => {
	let call!: Body;
	callTowerTool(((_n: string, _d: string, _p: unknown, body: Body) => { call = body; }) as never, false, async () => { throw new Error("the tower isn't live"); }, { waitOp: async () => ({ ok: true, text: "L3 answer queued" }) });
	assert.match((await call({ message: "report", why: "milestone", linkWait: { id: "L3", state: "done" } })).text, /L3 answer queued/);
});

test("targeted withdrawal cannot fall back to the old withdraw-all operation or header", async () => {
	const r = rig({ "device-resolve": () => MAC, "wait-cancel-one": () => ({ ok: true, text: "Withdrew L3." }) });
	await r.call({ message: "no longer needed", why: "milestone", waitsOn: { device: "mac", cancel: true, wait: "L3" } });
	assert.deepEqual(r.ops.at(-1), { op: "wait-cancel-one", device: "mac", wait: "L3" });
	assert.equal((r.calls[0]?.extra as { waitsOn?: unknown } | undefined)?.waitsOn, undefined);
});

test("the router's lines name the teammate device by remote= and device= without verified=, and a link wait as wait=L<n>", () => {
	const line = stamp({ from: { id: "sb-tower-w15x", name: "tower", role: "tower", workspace: "MP Center" }, kind: "link_wait", scope: "session", to: [{ id: "s", name: "work-on", role: "main" }], reply: false, wait: "L3", peer: { label: "waydosoft", short: "n2knna" } }, "waydosoft waits on this workspace");
	const f = fieldsOf(line)!;
	assert.deepEqual([f.kind, f.wait, f.remote, f.device, f.verified, f.reply], ["link_wait", "L3", "waydosoft", "n2knna", undefined, "none"]);
	assert.throws(() => stamp({ from: { id: "x", name: "x", role: "tower" }, kind: "link_wait", scope: "session", to: [], reply: false, peer: { label: "x", short: "NOPE!!" } }, "x"), /short id/);
});

test("D13: call_tower standing sends the message to the device's standing main through the router's standing-send: a question with why blocked, a notice with milestone; the tower gets no call for it", async () => {
	const r = rig({ "standing-send": (op) => ({ ok: true, text: `Your ${String(op.kind)} went to the standing main of mac (ibzkd5).`, details: { standing: op.kind } }) });
	await assert.rejects(r.call({ message: "m", why: "shared", standing: { device: "mac" } }), /standing goes with why blocked \(a question\) or milestone \(a notice\)/);
	await assert.rejects(r.call({ message: "m", why: "blocked", standing: { device: "mac" }, waitsOn: { device: "mac", what: "x" } }), /do not go together/);
	const asked = await r.call({ message: "Is approval-api !13 safe to merge before the train?", why: "blocked", standing: { device: "mac", what: "merge !13 before the train?" } });
	assert.match(asked.text, /^Your question went to the standing main of mac/);
	const told = await r.call({ message: "The box train 1121 landed.", why: "milestone", standing: { device: "mac" } });
	assert.match(told.text, /^Your notice went/);
	assert.deepEqual(r.ops, [{ op: "standing-send", device: "mac", kind: "question", what: "merge !13 before the train?", message: "Is approval-api !13 safe to merge before the train?" }, { op: "standing-send", device: "mac", kind: "notice", what: "", message: "The box train 1121 landed." }]);
	assert.equal(r.calls.length, 0, "nothing went to the tower");
});

test("D14: the boss's delegate escalates an approval with linkWait escalated and why blocked only; the router gets the state and the reason", async () => {
	const r = rig({ "wait-act": (op) => ({ ok: true, text: `L4 is ${String(op.state)}. The card goes to the boss on waydosoft, with your words as the reason.` }) });
	await assert.rejects(r.call({ message: "the boss picks the window", why: "milestone", linkWait: { id: "L4", state: "escalated" } }), /linkWait escalated goes with why blocked/);
	assert.equal(r.ops.length, 0, "nothing reached the router");
	const sent = await r.call({ message: "the boss picks the window", why: "blocked", linkWait: { id: "L4", state: "escalated" } });
	assert.match(sent.text, /^L4 is escalated\. The card goes to the boss on waydosoft/);
	assert.deepEqual(r.ops.at(-1), { op: "wait-act", id: "L4", state: "escalated", message: "the boss picks the window" });
});

test("an old worker call points to pool without calling the tower or link", async () => {
	const r = rig();
	for (const worker of [{ device: "box", branch: "fix/a" }, null]) await assert.rejects(r.call({ why: "milestone", message: "Fix A", worker }), /pool post.*for.*device/);
	assert.deepEqual(r.calls, []);
	assert.deepEqual(r.ops, []);
});
