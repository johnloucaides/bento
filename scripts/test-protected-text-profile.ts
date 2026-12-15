import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankText,decodeText,textBoundary,scalarText} from '../type/src/protected-text-profile.ts';

const raw=JSON.stringify(blankText('doc-1'));
const cases=[
 ['literal pair','"text":"A🧪B"',true],
 ['escaped pair',String.raw`"text":"A\ud83e\uddeaB"`,true],
 ['literal backslash',String.raw`"text":"\\ud800"`,true],
 ['replacement character',String.raw`"text":"\ufffd"`,true],
 ['high only',String.raw`"text":"\ud800"`,false],
 ['low only',String.raw`"text":"\udc00"`,false],
 ['high then ASCII',String.raw`"text":"\ud800x"`,false],
 ['high high',String.raw`"text":"\ud800\ud800"`,false],
 ['valid mark',String.raw`"text":"A\ud83e\uddeaB","marks":[{"t":"b","from":1,"to":3}]`,true],
 ['split mark start','"text":"A🧪B","marks":[{"t":"b","from":2,"to":3}]',false],
 ['split mark end','"text":"A🧪B","marks":[{"t":"b","from":1,"to":2}]',false],
] as const;
for(const [name,value,ok] of cases)test(name,()=>{
 const changed=raw.replace('"text":""',()=>value);assert.notEqual(changed,raw);
 if(ok)assert.doesNotThrow(()=>decodeText(changed));else assert.throws(()=>decodeText(changed));
});
test('malformed title',()=>assert.throws(()=>decodeText(raw.replace('"title":"Untitled"',()=>String.raw`"title":"\ud800"`))));
test('selection boundaries',()=>{
 assert.equal(scalarText('A🧪B'),true);assert.equal(scalarText('\ud800'),false);
 assert.deepEqual([0,1,2,3,4].map(n=>textBoundary('A🧪B',n)),[true,true,false,true,true]);
});
