import test from 'node:test';
import assert from 'node:assert/strict';
import {embedHistory,HISTORY_ID,HISTORY_TYPE} from './embedded-history.mjs';
const html='<!DOCTYPE html>\n<html><head><title>Bento</title></head><body></body></html>';
test('embedded history is an inert escaped block and preserves original HTML',()=>{
  const archive={title:'</script><script>alert(1)</script>',nested:{value:'<img src=x>'}};
  const saved=embedHistory(html,archive);
  const open='<script id="'+HISTORY_ID+'" type="'+HISTORY_TYPE+'">';
  const start=saved.indexOf(open),end=saved.indexOf('</script>',start);
  assert.ok(start>0&&end>start);
  assert.deepEqual(JSON.parse(saved.slice(start+open.length,end)),archive);
  assert.equal(saved.slice(0,start)+saved.slice(end+9),html);
  assert.equal((saved.match(/<script/g)||[]).length,1);
  assert.throws(()=>embedHistory(saved,archive),/clean/);
});
test('non-shell input fails closed',()=>{
  assert.throws(()=>embedHistory('<html><head></head></html>',{}),/clean/);
  assert.throws(()=>embedHistory('<!DOCTYPE html><html></html>',{}),/head/);
});
