import assert from 'node:assert/strict';
import test from 'node:test';
import { classify } from '../src/train/clash.ts';

test('one finding per pair; identity wins over path overlap', () => {
 const x = {tickets:['A'],branch:'a'}, y = {tickets:['B'],branch:'b'};
 assert.equal(classify(x,x,{paths:['p']})?.kind,'ticket');
 assert.equal(classify(x,{...y,branch:'a'}, {})?.kind,'branch');
 assert.equal(classify(x,y,{paths:['p']})?.kind,'files');
 assert.equal(classify(x,y,{conflicts:['p']})?.kind,'conflict');
 assert.equal(classify(x,y,{unknown:'missing'})?.kind,'unknown');
 assert.equal(classify(x,y,{}),undefined);
});
