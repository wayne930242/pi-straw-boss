// npm run gui:build, then node scripts/bench-gui-speed.mjs [--page]. Optional page probe needs agent-browser.
// All inputs, listeners and the optional browser profile belong to this run. Never print a request URL or a body.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { buildNet } from '../src/net.ts';
import { trackActivity } from '../src/activity.ts';
import { startGui } from '../src/gui.ts';

if(process.argv.includes('--inventory')) {
 const dir=join(import.meta.dirname,'../dist/gui');
 console.log('bundle_path\traw_B\tgzip_B\tbr5_B');
 for(const file of readdirSync(dir,{recursive:true}).sort()) {
  if(file.startsWith('.wire/')||!statSync(join(dir,file)).isFile()) continue;
  const bytes=readFileSync(join(dir,file));
  console.log([file,bytes.length,gzipSync(bytes).length,brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}).length].join('\t'));
 }
 process.exit(0);
}

const rows = (n, make) => Array.from({length:n}, (_, i) => make(i));
const workspaces = rows(10, i => ({workspace_id:`w${i}`, label:`Project ${i}`}));
const panes = rows(40, i => ({pane_id:`p${i}`, workspace_id:`w${i>>2}`, tab_id:`t${i}`, agent:'pi', tokens:{sb_role:'main'}}));
const sessions = panes.map((p,i) => ({id:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`, name:`main-${i}`, status:'thinking', herdrLocation:{paneId:p.pane_id, workspace:{id:p.workspace_id}, tab:{id:p.tab_id,label:`Tab ${i}`}}}));
const pool = rows(32, i => ({id:`I${i}`, project:'project', state:'open', kind:'once', subject:`Implement work item ${i}`, points:2}));
const yards = {projects:[{project:'project',forming:[],waiting:[],trains:rows(5,i => ({code:`train-${i}`,state:'live',steps:[],cars:rows(4,j => ({tickets:[`T${4*i+j}`],branch:`topic-${i}-${j}`,head:'f'.repeat(40),departs:'now',accepted:[]}))}))}]};
let at = 1700000000000;
const track = trackActivity(() => at);
const snapshot = () => ({...track(buildNet({panes,workspaces,sessions,sessionDir:import.meta.dirname,children:() => []})), yards, pool});
const times = [];
for (let batch = -1; batch < 5; batch++) {
 const start = performance.now();
 for(let i=0;i<200;i++) assert.equal(snapshot().bases.length,10);
 if(batch>=0) times.push((performance.now()-start)/200);
}
console.log('snapshot build ms (5 batches x 200)',times.map(x=>+x.toFixed(3)));

// Advance one main's tool on each 2 s poll; shorten only the wall interval, not the fixture clock.
let read = 0;
const expected = [];
const gui = await startGui({view:'standard',pollMs:10,pingMs:600000,idleMs:600000,read:async () => {
 if(read>0 && read<=30){at+=2000;sessions[read-1].status='tool:read';}
 const net = snapshot();
 if(read++<=30) expected.push(JSON.stringify(net));
 return net;
}});
try {
 const frames = await new Promise((resolve,reject) => {
  const seen=[]; let rest='';
  const req=get(gui.url+'events?delta=1',res=>{res.setEncoding('utf8');res.on('data',chunk=>{
   rest+=chunk; let end;
   while((end=rest.indexOf('\n\n'))>=0){const frame=rest.slice(0,end+2);rest=rest.slice(end+2);if(frame.startsWith('data:')||frame.startsWith('event: delta'))seen.push(frame);}
   if(seen.length===31){req.destroy();resolve(seen);}
  });});req.on('error',reject);req.setTimeout(5000,()=>req.destroy(new Error('stream stalled')));
 });
 let last = '';
 for(const [i,frame] of frames.entries()) {
  const payload = frame.split('data: ')[1].slice(0,-2);
  if(frame.startsWith('data:')) last = payload;
  else {const [start,end,insert]=JSON.parse(payload);last=last.slice(0,start)+insert+last.slice(end);}
  assert.equal(last,expected[i],`wrong snapshot at poll ${i}`);
 }
 const changes=frames.slice(1);
 console.log('initial frame B, updates, full resends, 60s B incl 4 pings',Buffer.byteLength(frames[0]),changes.length,changes.filter(f=>f.startsWith('data:')).length,changes.reduce((n,f)=>n+Buffer.byteLength(f),4*Buffer.byteLength('event: ping\ndata: \n\n')));
} finally {await gui.stop();}

if(process.argv.includes('--page')) {
 const app=await startGui({read:async()=>snapshot(),view:'standard',pollMs:600000,idleMs:600000,pingMs:600000, auto:{report:()=>({status:200,body:{report:null}})},lan:{panel:{pending:()=>({status:200,body:{pending:[]}})}}});
 const session='gui-speed-'+randomUUID(), run=promisify(execFile);
 const browser=async (...args)=>(await run('agent-browser',['--session',session,...args],{timeout:40000})).stdout;
 let requests=[];
 const observe=({request:req,response:res})=>{
  const path=(req.url??'').split('?')[0].slice(app.token.length+2);
  if(req.socket.localPort!==app.port)return;
  const name=path.startsWith('assets/')||path.startsWith('themes/')?basename(path):path||'index.html';
  const row={name,chunks:[]};requests.push(row);
  for(const method of ['write','end']){const original=res[method];res[method]=function(chunk,...args){if(typeof chunk==='string'||Buffer.isBuffer(chunk))row.chunks.push(Buffer.from(chunk));return original.call(this,chunk,...args);};}
  res.on('finish',()=>{row.status=res.statusCode;});
 };
 const incoming=channel('http.server.request.start');incoming.subscribe(observe);
 try {
  for(const label of ['cold','warm']){
   await browser('open','about:blank');requests=[];await browser('open',app.url);
   await browser('wait','--fn',`document.querySelector('#link')?.dataset.state==='live' && document.querySelector('#bases [data-key]') && performance.getEntriesByType('resource').some(r=>r.name.endsWith('/api/auto/report'))`);
   assert.ok(requests.every(r=>r.name==='events'||r.status===200),'all requests completed successfully');
   const result=requests.map(r=>[r.name,r.status??'SSE',Buffer.concat(r.chunks).length]);
   console.log(label,result.length,result.reduce((s,r)=>s+r[2],0),JSON.stringify(result));
  }
 } finally {incoming.unsubscribe(observe);await browser('close').finally(()=>app.stop());}
}
