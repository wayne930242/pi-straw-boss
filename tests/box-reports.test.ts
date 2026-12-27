import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodePlaintext,decodePlaintext} from '../src/link/kinds.ts';
import {UnitReporter} from '../src/link/unitstatus.ts';
import {reportList,reportIdle,seatDigest,type Reports} from '../src/link/reports.ts';

const rows=Array.from({length:20},(_,i)=>({handle:i.toString(16).padStart(2,'0').padEnd(16,'0'),name:'測試'.repeat(30),why:'wake',ready:2,workers:0,idle:1,moved:1,todos:[{id:1,subject:'測試'.repeat(200),at:1}]}));
const reports:Reports={rows,more:2,sb:'1',points:1,budget:4,room:1};
test('twenty busy rows fit 4 KiB; drill down shows the oldest work',()=>{
 const now=9*86400000, text=reportList('lab',reports,now);assert.ok(Buffer.byteLength(text)<=4096);assert.equal(text.split('\n').length,21);assert.match(text,/1 old/);
 assert.match(reportList('lab',reports,now,'1000'),/測試/);
 assert.deepEqual(decodePlaintext('unit-status',encodePlaintext('unit-status',{units:[],reports}))?.reports,reports);
});
test('the seat sees the current model and the reason a switch waits inside the report budget',()=>{
 const status={...reports,jobs:1,drain:1800000,warning:'x'.repeat(180),rows:rows.map(r=>({...r,model:'prov/old',stop:'switch waiting: line turn '+ 'x'.repeat(130)}))};
 const p=decodePlaintext('unit-status',encodePlaintext('unit-status',{units:[],reports:status}))!.reports!;
 const text=reportList('lab',p,1);assert.match(text,/prov\/old .*switch waiting: line turn/);assert.match(text,/drain until .*1 job/);assert.ok(Buffer.byteLength(text)<=4096,`${Buffer.byteLength(text)} bytes`);
});
test('loops do not mask idle; active turns, children, short monitors and line places do',()=>{
 const now=3600001;assert.equal(reportIdle('wake',1,now,0,false),true);assert.equal(reportIdle('watch',1,now-1,0,false),false);assert.equal(reportIdle('watch',1,now,0,false),true);
 for(const reason of ['turn','line','using'])assert.equal(reportIdle(reason,1,now,0,false),false);
 assert.equal(reportIdle('wake',1,now,1,false),false);assert.equal(reportIdle('wake',1,now,0,true),false);
});
test('only the capable delegate gets the private rows; digest coalesces for a minute',async()=>{
 const seen:string[]=[];const r=new UnitReporter({controllers:()=>['desk','other','old'].map(device=>({team:'t',device})),units:async()=>[],mains:async()=>[],caps:(_t,d)=>d==='old'?[]:['report.v1'],reports:async(_t,d)=>d==='desk'?reports:undefined,status:async(_t,d,_u,_m,p)=>{if(p)seen.push(d);},now:()=>100000,report:()=>'',log(){},notice:async()=>{}});
 await r.tick();assert.deepEqual(seen,['desk']);const digest=seatDigest();assert.ok(digest('desk',100000,['a']));assert.equal(digest('desk',110000,['a','b']),undefined);assert.match(digest('desk',161000,['a','b'])!,/b/);assert.equal(digest('desk',225000,['a','b']),undefined);
});
