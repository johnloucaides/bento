import assert from 'node:assert/strict';
import {test} from 'node:test';
import {atomize,breakY,type LineBox,type BreakBlock} from '../type/src/page-breaks.ts';

const boxes:LineBox[]=[{id:'a',top:0,bottom:20},{id:'a',top:20,bottom:40},{id:'b',top:40,bottom:60},{id:'c',top:60,bottom:80},{id:'c',top:80,bottom:100}];
const body:BreakBlock[]=[{id:'a'},{id:'b'},{id:'c'}];
test('ordinary text retains line-by-line geometry',()=>{
 const units=atomize(body,boxes);
 assert.equal(units.length,5);
 for(let start=0;start<=100;start+=5)for(let avail=20;avail<=100;avail+=5){
  let expected=Infinity;
  for(const line of boxes){
   if(line.top<start-0.5)continue;
   if(line.bottom-start>avail){if(line.top>start+0.5)expected=line.top;break;}
  }
  assert.equal(breakY(units,start,avail),expected);
 }
});
test('empty document geometry',()=>assert.equal(breakY(atomize([],[]),0,848),Infinity));
test('keep together moves the whole paragraph',()=>{
 const units=atomize([{id:'a'},{id:'b'},{id:'c',keepTogether:true}],boxes);
 assert.equal(units.length,4);
 assert.equal(breakY(units,0,90),60);
});
test('keep next fuses consecutive blocks',()=>{
 const units=atomize([{id:'a',keepNext:true},{id:'b'},{id:'c'}],boxes);
 assert.equal(units[0].bottom,60);
 assert.equal(units[0].lines.length,3);
 assert.equal(breakY(units,0,40),40);
});
test('explicit break overrides keep next',()=>{
 const units=atomize([{id:'a',keepNext:true},{id:'b',breakBefore:true},{id:'c'}],boxes);
 assert.equal(units[2].forced,true);
 assert.equal(breakY(units,0,100),40);
});
test('forced break does not repeat at page start',()=>{
 const units=atomize([{id:'a',breakBefore:true},{id:'b'},{id:'c'}],boxes);
 assert.equal(units[0].forced,true);
 assert.equal(units[1].forced,false);
 assert.equal(breakY(units,0,100),Infinity);
});
test('oversized kept group makes initial forward progress',()=>{
 const units=atomize([{id:'a',keepTogether:true},{id:'b'},{id:'c'}],boxes);
 assert.equal(breakY(units,0,25),20);
});
test('unowned boxes remain independent',()=>{
 const units=atomize([], [{top:0,bottom:20},{top:20,bottom:40}]);
 assert.equal(units.length,2);assert.equal(breakY(units,0,25),20);
});
test('large plain flow matches page boundaries without legacy feature imports',()=>{
 const rows=Array.from({length:10000},(_,i)=>({id:'p'+Math.floor(i/10),top:i*20,bottom:(i+1)*20}));
 const units=atomize([],rows);let start=0,n=0;
 for(;;){n++;const end=breakY(units,start,800);if(!Number.isFinite(end))break;assert(end>start);start=end;}
 assert.equal(n,250);
});
