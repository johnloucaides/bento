import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRevisionStore } from './revision-store.mjs';

const bytes = text => Buffer.from(`SYNTHETIC:${text}`);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-spike-'));
  const file = join(dir, 'library.db');
  const stores = [];
  t.after(() => { for (const store of stores) store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { file, open() { const store = openRevisionStore(file); stores.push(store); return store; }, close(store) { stores.splice(stores.indexOf(store), 1); store.close(); } };
}

test('immutable revisions survive close and reopen', t => {
  const f = fixture(t), a = f.open();
  const first = a.commit('deck', null, 'op1', bytes('one'));
  const second = a.commit('deck', first.revision, 'op2', bytes('two'));
  f.close(a);
  const b = f.open();
  assert.equal(b.head('deck'), second.revision);
  assert.deepEqual(b.read('deck', first.revision).payload, bytes('one'));
  assert.deepEqual(b.read('deck', second.revision).payload, bytes('two'));
});

test('independent connections reject stale writes', t => {
  const f = fixture(t), a = f.open(), b = f.open();
  const root = a.commit('deck', null, 'op1', bytes('one'));
  const winner = b.commit('deck', root.revision, 'op2', bytes('two'));
  assert.throws(() => a.commit('deck', root.revision, 'op3', bytes('three')), /revision conflict/);
  assert.equal(a.head('deck'), winner.revision);
});

test('retry is idempotent even after head advances', t => {
  const a = fixture(t).open();
  const root = a.commit('deck', null, 'op1', bytes('one'));
  const next = a.commit('deck', root.revision, 'op2', bytes('two'));
  assert.deepEqual(a.commit('deck', null, 'op1', bytes('one')), root);
  assert.equal(a.head('deck'), next.revision);
  assert.throws(() => a.commit('deck', null, 'op1', bytes('changed')), /operation conflict/);
  assert.throws(() => a.commit('deck', root.revision, 'op1', bytes('one')), /operation conflict/);
});

test('workspace identifiers scope reads and operations', t => {
  const a = fixture(t).open();
  const one = a.commit('alpha', null, 'op1', bytes('one'));
  const two = a.commit('beta', null, 'op1', bytes('two'));
  assert.notEqual(one.revision, two.revision);
  assert.throws(() => a.read('beta', one.revision), /unavailable/);
  assert.throws(() => a.commit('beta', one.revision, 'op2', bytes('one')), /revision conflict/);
});

test('failed head update rolls back revision and operation', t => {
  const f = fixture(t), a = f.open();
  const root = a.commit('deck', null, 'op1', bytes('one'));
  const raw = new DatabaseSync(f.file);
  try {
    raw.exec("CREATE TRIGGER reject_head BEFORE UPDATE ON heads BEGIN SELECT RAISE(ABORT, 'injected'); END;");
    assert.throws(() => a.commit('deck', root.revision, 'op2', bytes('two')), /injected/);
    assert.equal(a.head('deck'), root.revision);
    assert.equal(raw.prepare('SELECT count(*) AS n FROM revisions').get().n, 1);
    raw.exec('DROP TRIGGER reject_head');
    assert.equal(a.commit('deck', root.revision, 'op2', bytes('two')).parent, root.revision);
  } finally { raw.close(); }
});

test('corrupted bytes rejected on read and retry', t => {
  const f = fixture(t), a = f.open();
  const root = a.commit('deck', null, 'op1', bytes('one'));
  const raw = new DatabaseSync(f.file);
  try { raw.prepare('UPDATE revisions SET payload=?').run(bytes('changed')); } finally { raw.close(); }
  assert.throws(() => a.read('deck', root.revision), /corrupt revision/);
  assert.throws(() => a.commit('deck', null, 'op1', bytes('one')), /corrupt revision/);
});

test('reject nonfixture, oversized payload and invalid identifiers', t => {
  const a = fixture(t).open();
  assert.throws(() => a.commit('deck', null, 'op', Buffer.from('plain')), /synthetic fixtures only/);
  assert.throws(() => a.commit('deck', null, 'op', Buffer.alloc(16 * 1024 * 1024 + 1)), /invalid fixture/);
  assert.throws(() => a.commit('../deck', null, 'op', bytes('one')), /invalid identifier/);
  assert.equal(a.head('deck'), null);
  assert.equal(a.capabilities.encryption, false);
});
