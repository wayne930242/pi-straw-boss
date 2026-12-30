import assert from 'node:assert/strict';
import {test} from 'node:test';
import {giveEnd,type GiveFacts} from '../src/server/gives.ts';

const mains=['present','parked','brief','absent','closed','succeeded'] as const;
// Six answers per row, in the order above. H = hold, F = finish, R = return home.
const cases:[GiveFacts['car'],GiveFacts['copy'],string][]=[
 ['none','open',       'HHHRRH'],
 ['none','linked',     'FFFFFF'],
 ['none','completed',  'FFFFFF'],
 ['none','none',       'HHHRRH'],
 ['flying','open',     'HHHHHH'],
 ['flying','linked',   'HHHHHH'],
 ['flying','completed','HHHHHH'],
 ['flying','none',     'HHHHHH'],
 ['landed','open',     'HHHRRH'],
 ['landed','linked',   'FFFFFF'],
 ['landed','completed','FFFFFF'],
 ['landed','none',     'FFFFFF'],
 ['back','open',       'HHHRRH'],
 ['back','linked',     'HHHRRH'],
 ['back','completed',  'FFFFFF'],
 ['back','none',       'HHHRRH'],
 ['unknown','open',    'HHHRRH'],
 ['unknown','linked',  'HHHRRH'],
 ['unknown','completed','FFFFFF'],
 ['unknown','none',    'HHHRRH'],
];
const report={branch:'fix',sha:'none',review:'ok',open:'',results:'checks passed'};
for(const [car,copy,row] of cases)for(const [i,main] of mains.entries())test(`${car}, ${copy}, ${main}: ${row[i]}`,()=>{
 const answer=giveEnd({car,copy,main,report:copy==='completed'||copy==='linked'?report:undefined,name:'car:abcdef0',reason:'tests failed'});
 assert.equal(({hold:'H',finish:'F',home:'R'})[answer.kind],row[i]);
 if(answer.kind==='home')assert.match(answer.why,car==='back'?/came back: tests failed/:car==='unknown'?/check whether it landed/:/closed|absent/);
 if(answer.kind==='finish'){
  if(car==='landed')assert.match(answer.report.results,/car:abcdef0/);
  else if(car==='back')assert.match(answer.report.results,/checks passed.*car:abcdef0.*came back: tests failed/);
  else assert.deepEqual(answer.report,report);
 }
});
