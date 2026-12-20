#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Autosave per-app database rig.
//
//   esbuild scripts/test-autosave.ts --bundle --platform=node --format=esm ...
//   BENTO_TEST_APP=bento-slides node <bundle>
//   BENTO_TEST_APP=bento-spaces node <bundle>
//
// (bundled so `fake-indexeddb` resolves from slides/node_modules, matching
// test-clipboard and test-validate)
//
// WHAT THIS PROVES. Every app used to share one IndexedDB database,
// `bento-autosave`, and one `DB_VERSION`. Two failures, one shared:
//
//   1. Snapshots from different apps piled into one store wherever they share
//      an origin — bento.page, or any local server. bento/spaces has been
//      writing into bento/slides' database since its scaffold landed.
//   2. Worse, and asymmetric: DB_VERSION was shared too. A new app bumping it
//      to 2 makes every ALREADY-SHIPPED shell of every other app throw
//      VersionError on open and lose autosave outright. Shipped shells are
//      frozen code — they go on opening version 1 forever, and 1.0.11 files
//      are in the world today.
//
// The rename alone would silently drop every user's recovery snapshot and
// their whole version timeline — a visible feature emptying itself, which is
// a bug report rather than a migration. So the properties tested here are:
// the database is named per app, the legacy contents are carried over ONCE,
// the legacy database is left intact for shells that still write to it, and a
// second run neither duplicates the timeline nor resurrects deleted rows.

import 'fake-indexeddb/auto'
import { spawnSync } from 'node:child_process'
import { ExtensionBackend, resetDocStoreForTest, type RecoveryTransport } from '../kernel/src/docstore.ts'
import { planRecoveryChunks, RECOVERY_CHUNK_BYTES } from '../kernel/src/recovery-chunks.ts'
import { transferRecoveryChunks, type RecoveryChunkTransport } from '../kernel/src/recovery-transfer.ts'
import * as hostStore from '../home/webext/src/store.js'
import { configureApp } from '../kernel/src/app.ts'
import { setEncryptionPassword } from '../kernel/src/save.ts'
import { recoveryDelta, materializeRecovery } from '../kernel/src/autosave-delta.ts'
import { createRecoveryJournalStores, readRecoveryJournal, commitRecoveryJournal, purgeRecoveryJournal } from '../kernel/src/autosave-journal.ts'
import { putRecovery, getRecovery, addVersion, listVersions, recoveryLooksOlder, checkpointRecovery, clearRecovery, clearVersions } from '../kernel/src/autosave.ts'
import * as autosave from '../kernel/src/autosave.ts'
// Red-on-base runs the new rig over the old implementation.
const listVersionSummaries: (docId: string) => Promise<{ id: number; at: number }[]> = Reflect.get(autosave, 'listVersionSummaries') ?? listVersions
const readVersion: (docId: string, id: number) => Promise<import('../kernel/src/autosave.ts').Snapshot | null> = Reflect.get(autosave, 'readVersion') ?? (async (docId, id) => (await listVersions(docId)).find(v => v.id === id) ?? null)

const APP = process.env.BENTO_TEST_APP || 'bento-slides'
const EXPECTED_DB = `${APP}-autosave`
const LEGACY = 'bento-autosave'

let failures = 0
let checks = 0
function ok(cond: boolean, msg: string) {
  checks++
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`) }
  else console.log(`  ok    ${msg}`)
}

const open = (name: string, version?: number): Promise<IDBDatabase> =>
  new Promise((res, rej) => {
    const q = version ? indexedDB.open(name, version) : indexedDB.open(name)
    q.onupgradeneeded = () => {
      const d = q.result
      if (!d.objectStoreNames.contains('recovery')) d.createObjectStore('recovery', { keyPath: 'docId' })
      if (!d.objectStoreNames.contains('versions')) {
        const s = d.createObjectStore('versions', { keyPath: 'id', autoIncrement: true })
        s.createIndex('docId', 'docId', { unique: false })
      }
    }
    q.onsuccess = () => res(q.result)
    q.onerror = () => rej(q.error)
  })

const readAll = (db: IDBDatabase, store: string): Promise<any[]> =>
  new Promise((res) => {
    if (!db.objectStoreNames.contains(store)) return res([])
    const r = db.transaction(store, 'readonly').objectStore(store).getAll()
    r.onsuccess = () => res(r.result ?? [])
    r.onerror = () => res([])
  })

const dbNames = async () => (await indexedDB.databases()).map((d: any) => d.name).sort()

// ---- a subsequent page boot must not load unrelated recovery bodies -------
// Use a fresh process because the kernel caches its opened database per page.
if (process.argv.includes('--populated-migration')) {
  const db = await open(EXPECTED_DB, 1)
  const legacy = await open(LEGACY, 1)
  const json = JSON.stringify({ assets: { image: 'A'.repeat(4_000_000) } })
  const seed = (database: IDBDatabase, rows: any[]) => new Promise<void>((resolve, reject) => {
    const t = database.transaction('recovery', 'readwrite')
    for (const row of rows) t.objectStore('recovery').put(row)
    t.oncomplete = () => resolve()
    t.onabort = () => reject(t.error)
  })
  await seed(db, Array.from({ length: 3 }, (_, i) => ({
    docId: 'populated-' + i, title: 'existing', at: 1, json,
  })))
  await seed(legacy, [{ docId: 'legacy-only', title: 'old', at: 1, json: '{}' }])
  db.close(); legacy.close()
  configureApp({ appId: APP, appName: APP, manifestUrl: 'https://example.invalid/m.json' })
  let counts = 0, bodyReads = 0
  const p = IDBObjectStore.prototype
  const originalCount = p.count, originalGetAll = p.getAll
  p.count = function(...args) {
    if (this.name === 'recovery') counts++
    return originalCount.apply(this, args)
  }
  p.getAll = function(...args) {
    if (this.name === 'recovery') bodyReads++
    return originalGetAll.apply(this, args)
  }
  try {
    ok(await getRecovery('legacy-only') === null, 'populated target still skips legacy migration')
    ok(counts === 1 && bodyReads === 0, 'migration eligibility counts records without reading any recovery bodies')
    ok((await getRecovery('populated-0'))?.json === json, 'existing recovery still restores exact content')
  } finally {
    p.count = originalCount; p.getAll = originalGetAll
  }
  console.log('Migration fixture: ' + (3 * json.length) + ' existing JSON characters; no bulk recovery body read')
  process.exit(failures ? 1 : 0)
}
{
  const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1], '--populated-migration'],
    { env: process.env, stdio: 'inherit' })
  ok(child.status === 0 && !child.error, 'fresh populated-page migration regression passes')
}

// A separate page for each failure mode: the kernel caches an open result.
if (process.argv.includes('--missing-idb-capture') || process.argv.includes('--failed-idb-capture')) {
  const missing = process.argv.includes('--missing-idb-capture')
  configureApp({ appId: APP, appName: APP, manifestUrl: 'https://example.invalid/m.json' })
  resetDocStoreForTest(null)
  const idbDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')!
  const originalOpen = IDBFactory.prototype.open
  if (missing) Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined })
  else {
    IDBFactory.prototype.open = function() { throw Error('simulated storage denial') }
    ok(await getRecovery('capture-unavailable') === null, 'database open failure is observed before capture')
  }
  const doc = { docId: 'capture-unavailable', title: 'large deck', assets: { image: 'A'.repeat(4_000_000) } }
  const original = JSON.stringify
  let captures = 0
  JSON.stringify = ((value: unknown, ...args: unknown[]) => {
    if (value && typeof value === 'object' && (value as any).docId === doc.docId && (value as any).assets) captures++
    return Reflect.apply(original, JSON, [value, ...args])
  }) as typeof JSON.stringify
  try {
    ok(!await putRecovery(doc), 'unavailable standalone recovery is not acknowledged')
    ok(!await checkpointRecovery(doc, true), 'unavailable paired checkpoint is not acknowledged')
    await addVersion(doc)
    ok(captures === 0, 'unavailable local storage does not serialize any full document')
    let held: Uint8Array | null = null
    resetDocStoreForTest({
      async set(_name, bytes) { held = bytes; return 'stored' },
      async get() { return held },
      async list() { return held ? ['recovery'] : [] },
      async delete() { held = null; return true },
    })
    ok(await checkpointRecovery(doc, true), 'host recovery still succeeds despite local storage failure')
    const hosted = await getRecovery(doc.docId)
    ok(!!hosted && JSON.parse(hosted.json).assets.image === doc.assets.image, 'host recovery preserves exact content')
    ok(captures === 1, 'host recovery captures once; only local-only captures are skipped')
  } finally {
    JSON.stringify = original
    resetDocStoreForTest(null)
    IDBFactory.prototype.open = originalOpen
    if (missing) Object.defineProperty(globalThis, 'indexedDB', idbDescriptor)
  }
  process.exit(failures ? 1 : 0)
}
for (const mode of ['--missing-idb-capture', '--failed-idb-capture']) {
  const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1], mode],
    { env: process.env, stdio: 'inherit' })
  ok(child.status === 0 && !child.error, 'fresh page unavailable capture regression: ' + mode)
}

// ---- seed the shared legacy database, as a pre-upgrade user would have it ---
// Both apps' rows, because both wrote here.
const now = Date.now()
{
  const legacy = await open(LEGACY, 1)
  await new Promise<void>((res) => {
    const t = legacy.transaction(['recovery', 'versions'], 'readwrite')
    t.objectStore('recovery').put({ docId: 'deck-uuid-1', at: now, title: 'A deck', json: '{"a":1}' })
    t.objectStore('recovery').put({ docId: 'space-uuid-1', at: now, title: 'A space', json: '{"b":2}' })
    for (let i = 0; i < 3; i++) {
      t.objectStore('versions').add({ docId: 'deck-uuid-1', at: now - i * 1000, title: `v${i}`, json: '{}' })
    }
    t.oncomplete = () => res()
  })
  legacy.close()
}

configureApp({ appId: APP, appName: APP, manifestUrl: 'https://example.invalid/m.json' })

// ---- first use triggers open + migration -----------------------------------
const carried = await getRecovery('deck-uuid-1')
ok((await dbNames()).includes(EXPECTED_DB), `the database is named ${EXPECTED_DB}, not the shared ${LEGACY}`)
ok(carried !== null && carried.title === 'A deck',
  `a recovery snapshot written before the rename is still found (got ${carried ? carried.title : 'null'})`)
ok((await getRecovery('space-uuid-1')) !== null,
  'rows the OTHER app wrote are carried too — nothing records which app wrote a snapshot, and a uuid docId can never collide')
ok((await listVersions('deck-uuid-1')).length === 3,
  `the version timeline survives the rename (got ${(await listVersions('deck-uuid-1')).length}/3)`)

// ---- the legacy database is COPIED, never moved -----------------------------
// Shells already shipped keep writing to the old name; emptying it would break
// the copy of the app the user opens next.
{
  const legacy = await open(LEGACY)
  const rec = await readAll(legacy, 'recovery')
  const ver = await readAll(legacy, 'versions')
  legacy.close()
  ok(rec.length === 2 && ver.length === 3,
    `the legacy database is left intact for shipped shells (${rec.length} recovery, ${ver.length} versions)`)
}

// ---- the new database is live ----------------------------------------------
ok(await putRecovery({ docId: 'deck-uuid-1', title: 'A deck, edited', json: '' } as any),
  'putRecovery reports success against the per-app database')
ok((await getRecovery('deck-uuid-1'))!.title === 'A deck, edited', 'the newer snapshot wins')

// ---- migration runs ONCE ---------------------------------------------------
// A second pass would duplicate the timeline, and would resurrect any snapshot
// the user had deleted. Re-running the migration against a populated target
// must be a no-op.
await addVersion({ docId: 'deck-uuid-1', title: 'v3', json: '{}' } as any)
const after = await listVersions('deck-uuid-1')
ok(after.length === 4, `adding one version gives 4, not 7 — the legacy rows were not copied twice (got ${after.length})`)

// ---- a snapshot is CONTENT ONLY — it never carries doc.collab --------------
// Every autosave writes to IndexedDB, whose origin is shared across all local
// documents, so a snapshot must not carry the live-room secrets in doc.collab.
// Restore takes collab from the file that is open, not the snapshot, so content
// recovery is unaffected.
{
  const secretDoc = {
    docId: 'deck-collab', title: 'Shared deck',
    slides: [{ id: 's1', elements: [{ id: 'e1', html: 'CONTENT-STAYS' }] }],
    collab: {
      room: 'wROOMROOMROOM', key: 'READCAP-b64', on: true, v: 2, owner: 'OWNERPUB', role: 'writer',
      ownerPriv: 'OWNERPRIV-pkcs8', writerPriv: 'WRITERPRIV-pkcs8',
      invite: { pub: 'IPUB', priv: 'INVITEPRIV-pkcs8', role: 'writer', sig: 's', key: 'SHOWKEY-b64' },
      audience: 'AUDTICKET',
    },
  } as any
  await putRecovery(secretDoc)
  const snap = (await getRecovery('deck-collab'))!
  const parsed = JSON.parse(snap.json)
  ok(!('collab' in parsed), 'a recovery snapshot drops doc.collab entirely')
  for (const s of ['READCAP', 'OWNERPRIV', 'WRITERPRIV', 'INVITEPRIV', 'SHOWKEY', 'AUDTICKET', 'wROOMROOMROOM'])
    ok(!snap.json.includes(s), `no ${s} (key/priv/invite/room) in the recovery snapshot`)
  ok(snap.json.includes('CONTENT-STAYS'), 'but the document content is kept — recovery still restores it')

  await addVersion(secretDoc)
  const v = (await listVersions('deck-collab'))[0]
  ok(!('collab' in JSON.parse(v.json)), 'a version snapshot drops collab too')
  ok(!v.json.includes('OWNERPRIV') && v.json.includes('CONTENT-STAYS'), 'version keeps content, not secrets')
}

// recoveryLooksOlder — the WARN signal (maintainer ruling): snap.at (ms) vs
// doc.modified (ISO). A SIGNAL only; it never hides the offer.
{
  const snap = (at: number) => ({ docId: 'd', at, title: 't', json: '{}' })
  const iso = (s: string) => ({ modified: s })
  ok(recoveryLooksOlder(snap(Date.parse('2026-01-01T00:00:00Z')), iso('2026-02-01T00:00:00Z')) === true,
    'a snapshot older than the file is flagged (number ms vs ISO string, compared as ms)')
  ok(recoveryLooksOlder(snap(Date.parse('2026-03-01T00:00:00Z')), iso('2026-02-01T00:00:00Z')) === false,
    'a newer snapshot is not flagged')
  ok(recoveryLooksOlder(snap(Date.parse('2026-02-01T00:00:00Z')), iso('2026-02-01T00:00:00Z')) === false,
    'equal times are not "older"')
  ok(recoveryLooksOlder(snap(123), {}) === false, 'no modified on the file (old doc) → say nothing (false)')
  ok(recoveryLooksOlder(snap(123), iso('not a date')) === false, 'an unparseable modified → say nothing')
  ok(recoveryLooksOlder(snap(200), { modified: 100 }) === false && recoveryLooksOlder(snap(100), { modified: 200 }) === true,
    'a numeric modified is compared directly (both-ms path)')
}


console.log('\nasset-delta recovery payload (not yet connected to persistence)')
{
  const doc = { docId: 'large-journal', title: 'large deck', collab: { key: 'PRIVATE-KEY' },
    slides: Array.from({ length: 1487 }, (_, i) => ({ id: 's' + i, html: 'x'.repeat(4000) })),
    assets: Object.fromEntries(Array.from({ length: 135 }, (_, i) => ['asset-' + i,
      'data:image/png;base64,' + 'A'.repeat(999_976) + String(i).padStart(4, '0')])),
  }
  const initial = recoveryDelta(doc)!
  const persisted = { ...initial.put }
  const baseBytes = Object.values(persisted).reduce((n, v) => n + v.length, 0)
  ok(baseBytes >= 135_000_000, 'baseline contains 135 MB of immutable asset strings')
  ok(!initial.manifest.metadata.includes('PRIVATE-KEY'), 'no collaboration secrets in recovery metadata')
  const start = performance.now()
  let mediaWrites = 0, metadataWrites = 0
  for (let i = 0; i < 8; i++) {
    doc.slides[i].html = 'edit ' + i
    const delta = recoveryDelta(doc, persisted)!
    mediaWrites += Object.values(delta.put).reduce((n, v) => n + v.length, 0)
    metadataWrites += delta.manifest.metadata.length
    ok(delta.remove.length === 0, 'ordinary edit does not remove assets')
  }
  console.log('  measured: eight payload plans, ' + mediaWrites + ' asset characters to write, ' +
    metadataWrites + ' metadata characters, ' + (performance.now() - start).toFixed(1) + ' ms')
  ok(mediaWrites === 0, 'eight ordinary edits write zero unchanged media in the proposed journal')
  doc.assets['asset-0'] = 'replacement'
  delete doc.assets['asset-1']
  doc.assets['new'] = 'new media'
  const delta = recoveryDelta(doc, persisted)!
  ok(Object.keys(delta.put).join() === 'asset-0,new' && delta.remove.join() === 'asset-1', 'only additions, replacements and deletions are written')
  for (const key of delta.remove) delete persisted[key]
  Object.assign(persisted, delta.put)
  const restored = materializeRecovery(delta.manifest, persisted)
  const { collab: _collab, ...expected } = doc
  ok(restored !== null && JSON.stringify(JSON.parse(restored)) === JSON.stringify(expected), 'restoration reconstructs full content without collaboration secrets')
  ok(materializeRecovery(delta.manifest, {}) === null, 'missing asset generation is rejected')
  ok(materializeRecovery(delta.manifest, { ...persisted, extra: 'unexpected' }) === null, 'extra asset generation is rejected')
  ok(materializeRecovery({ ...delta.manifest, docId: 'wrong' }, persisted) === null, 'wrong document identity is rejected')
  ok(materializeRecovery({ ...delta.manifest, metadata: '{' }, persisted) === null, 'corrupt metadata is rejected')
  const absent = recoveryDelta({ docId: 'a', title: 'absent' })!
  const empty = recoveryDelta({ docId: 'b', title: 'empty', assets: {} } as any)!
  ok(!Object.hasOwn(JSON.parse(materializeRecovery(absent.manifest, {})!), 'assets'), 'absent asset field stays absent')
  ok(Object.hasOwn(JSON.parse(materializeRecovery(empty.manifest, {})!), 'assets'), 'empty asset dictionary stays present')
  ok(recoveryDelta({ docId: 'c', title: 'unsupported', assets: { bad: 1 } } as any) === null, 'unsupported asset shape falls back to full snapshot')
  const hostile = JSON.parse('{"docId":"d","title":"keys","assets":{"__proto__":"asset","constructor":"another"}}')
  const safe = recoveryDelta(hostile)!
  ok(Object.hasOwn(safe.put, '__proto__') && JSON.parse(materializeRecovery(safe.manifest, safe.put)!).assets.__proto__ === 'asset',
    'special asset keys stay own data, not prototype setters')
}


console.log('\natomic recovery journal storage (experimental, separate database)')
{
  const name = EXPECTED_DB + '-journal-test'
  const openJournal = (): Promise<IDBDatabase> => new Promise((res, rej) => {
    const q = indexedDB.open(name, 1)
    q.onupgradeneeded = () => createRecoveryJournalStores(q.result)
    q.onsuccess = () => res(q.result)
    q.onerror = () => rej(q.error)
  })
  let db = await openJournal()
  const peer = await openJournal()
  let sealed = false
  const seal = () => sealed
  const doc = { docId: 'journal-a', title: 'original', assets: { a: 'A'.repeat(1_000_000), b: 'B'.repeat(1_000_000) } }
  const other = { docId: 'journal-b', title: 'other', assets: { a: 'other asset' } }
  const read = () => readRecoveryJournal(db, doc.docId, seal)
  const write = (expected: string | null, next = doc, previous: Readonly<Record<string, string>> = {}) =>
    commitRecoveryJournal(db, doc.docId, expected, recoveryDelta(next, previous)!, seal)
  const original = await write(null)
  ok(original.kind === 'stored', 'initial snapshot committed')
  if (original.kind !== 'stored') throw Error('initial journal write failed')
  ok((await commitRecoveryJournal(db, other.docId, null, recoveryDelta(other)!, seal)).kind === 'stored', 'separate document stored')
  const base = await read()
  if (base.kind !== 'stored') throw Error('initial read failed')
  ok(base.assets.a === doc.assets.a && base.assets.b === doc.assets.b, 'read returns committed asset generation')
  const before = base.assets
  const nativePut = IDBObjectStore.prototype.put
  let mediaPuts = 0
  let mediaChars = 0
  IDBObjectStore.prototype.put = function(value, key) {
    if (this.name === 'recovery-assets') { mediaPuts++; mediaChars += value.value.length }
    return nativePut.call(this, value, key)
  }
  let generation = base.generation
  try {
    for (let i = 0; i < 8; i++) {
      doc.title = 'edit ' + i
      const result = await write(generation, doc, before)
      if (result.kind !== 'stored') throw Error('metadata update failed: ' + result.kind)
      generation = result.generation
    }
    ok(mediaPuts === 0 && mediaChars === 0, 'eight committed metadata edits write zero unchanged asset records')
    doc.assets.a = 'replacement'
    const result = await write(generation, doc, before)
    if (result.kind !== 'stored') throw Error('asset replacement failed')
    generation = result.generation
    ok(mediaPuts === 1 && mediaChars === 'replacement'.length, 'only the replacement asset record is written')
  } finally { IDBObjectStore.prototype.put = nativePut }
  db.close()
  db = await openJournal()
  const reopened = await read()
  if (reopened.kind !== 'stored') throw Error('reopen failed')
  ok(reopened.generation === generation && JSON.parse(materializeRecovery(reopened.manifest, reopened.assets)!).title === 'edit 7' &&
    reopened.assets.a === 'replacement' && reopened.assets.b === before.b, 'reopen restores latest coherent generation')
  // Two tabs prepared independent changes from the SAME base; exactly one can win.
  const left = { ...doc, title: 'left', assets: { ...doc.assets, a: 'left' } }
  const right = { ...doc, title: 'right', assets: { ...doc.assets, a: 'right' } }
  const [l, r] = await Promise.all([
    write(generation, left, reopened.assets),
    commitRecoveryJournal(peer, doc.docId, generation, recoveryDelta(right, reopened.assets)!, seal),
  ])
  ok([l.kind, r.kind].sort().join() === 'conflict,stored', 'concurrent stale writer is rejected, exactly one commit wins')
  const winner = await read()
  if (winner.kind !== 'stored') throw Error('winner read failed')
  const winningDoc = JSON.parse(materializeRecovery(winner.manifest, winner.assets)!)
  ok(winningDoc.title === winningDoc.assets.a && ['left', 'right'].includes(winningDoc.title), 'winning metadata and asset value are from the same transaction')
  // Simulate a failure AFTER the manifest request succeeds but BEFORE the
  // transaction commits. No false success, and previous content survives.
  IDBObjectStore.prototype.put = function(value, key) {
    const req = nativePut.call(this, value, key)
    if (this.name === 'recovery-manifests') {
      const tx = this.transaction
      req.addEventListener('success', () => tx.abort(), { once: true })
    }
    return req
  }
  try {
    const aborted = await write(winner.generation, { ...doc, title: 'interrupted', assets: { ...doc.assets, a: 'interrupted' } }, winner.assets)
    ok(aborted.kind === 'failed', 'interrupted transaction does not acknowledge a backup')
  } finally { IDBObjectStore.prototype.put = nativePut }
  const afterAbort = await read()
  ok(afterAbort.kind === 'stored' && afterAbort.generation === winner.generation && afterAbort.assets.a === winner.assets.a,
    'interrupted update rolls back manifest AND replacement bytes')
  // A malformed delta must not commit a manifest with missing assets.
  const bad = recoveryDelta(doc, winner.assets)!
  bad.manifest.assetKeys = ['missing']
  ok((await commitRecoveryJournal(db, doc.docId, winner.generation, bad, seal)).kind === 'invalid', 'inconsistent asset key set rejected')
  // Flip the seal after scheduling, before the queued transaction executes.
  const pending = write(winner.generation, doc, winner.assets)
  sealed = true
  ok((await pending).kind === 'sealed', 'pending write rechecks seal inside transaction')
  ok((await read()).kind === 'sealed', 'sealed read refuses content')
  ok((await write(winner.generation, doc, winner.assets)).kind === 'sealed', 'sealed write refuses content')
  const purged = await purgeRecoveryJournal(db, doc.docId)
  ok(purged.kind === 'stored', 'purge transaction completes while sealed')
  sealed = false
  const cleared = await read()
  ok(cleared.kind === 'empty' && cleared.generation !== null, 'purge removes assets and manifest content, retains only generation fence')
  ok((await write(winner.generation, doc, winner.assets)).kind === 'conflict', 'delayed writer cannot resurrect purged content')
  ok((await write(null)).kind === 'conflict', 'delayed first-write cannot bypass purge fence')
  const otherRead = await readRecoveryJournal(peer, other.docId, seal)
  ok(otherRead.kind === 'stored' && otherRead.assets.a === 'other asset', 'purge leaves unrelated documents untouched')
  const rowCount = await new Promise<number>((res, rej) => {
    const q = db.transaction('recovery-assets').objectStore('recovery-assets').index('docId').count(doc.docId)
    q.onsuccess = () => res(q.result)
    q.onerror = () => rej(q.error)
  })
  ok(rowCount === 0, 'no plaintext asset records remain for purged document')
  // Orphan content is detected and scoped purge removes it too.
  await new Promise<void>((res, rej) => {
    const t = db.transaction('recovery-assets', 'readwrite')
    t.objectStore('recovery-assets').put({ docId: doc.docId, key: 'orphan', value: 'ORPHAN-PLAINTEXT' })
    t.oncomplete = () => res()
    t.onabort = () => rej(t.error)
  })
  ok((await read()).kind === 'corrupt', 'orphan assets cannot be offered as a coherent snapshot')
  await purgeRecoveryJournal(db, doc.docId)
  ok((await read()).kind === 'empty', 'purge removes orphan assets')
  db.close()
  peer.close()
}


console.log('\ncompatible recovery checkpoint: capture once and acknowledge commit')
{
  const doc = { docId: 'paired-recovery', title: 'first revision', assets: { large: 'A'.repeat(2_000_000) },
    collab: { key: 'NEVER-STORE-THIS' } }
  const original = JSON.stringify
  const nativePut = IDBObjectStore.prototype.put
  let captured = 0
  JSON.stringify = ((value: unknown, ...args: unknown[]) => {
    if (value && typeof value === 'object' && (value as any).docId === doc.docId && (value as any).assets) captured++
    return Reflect.apply(original, JSON, [value, ...args])
  }) as typeof JSON.stringify
  IDBObjectStore.prototype.put = function(value, key) {
    const req = nativePut.call(this, value, key)
    if (this.name === 'recovery' && value.docId === doc.docId) {
      // An edit after recovery capture must not leak into its paired version.
      doc.title = 'later edit'
      doc.assets.large = 'later asset'
    }
    return req
  }
  try {
    ok(await checkpointRecovery(doc, true), 'combined checkpoint commits recovery')
    ok(captured === 1, 'recovery and version capture JSON exactly once')
  } finally {
    JSON.stringify = original
    IDBObjectStore.prototype.put = nativePut
  }
  const snap = await getRecovery(doc.docId)
  const versions = await listVersions(doc.docId)
  ok(!!snap && versions.length === 1 && snap.json === versions[0].json, 'both legacy-format records contain the exact same captured revision')
  ok(!!snap && JSON.parse(snap.json).title === 'first revision' &&
    JSON.parse(snap.json).assets.large.length === 2_000_000 && !snap.json.includes('NEVER-STORE-THIS'),
    'paired snapshot excludes secrets and preserves captured media')
  ok(await checkpointRecovery(doc, false), 'recovery-only checkpoint succeeds')
  ok((await listVersions(doc.docId)).length === 1, 'recovery-only checkpoint adds no version')
  const before = await getRecovery(doc.docId)
  IDBObjectStore.prototype.put = function(value, key) {
    const req = nativePut.call(this, value, key)
    if (this.name === 'recovery' && value.docId === doc.docId) {
      const tx = this.transaction
      req.addEventListener('success', () => tx.abort(), { once: true })
    }
    return req
  }
  try {
    doc.title = 'aborted write'
    ok(!(await putRecovery(doc)), 'request success followed by abort does not report backed up')
  } finally { IDBObjectStore.prototype.put = nativePut }
  ok((await getRecovery(doc.docId))?.json === before?.json, 'aborted recovery preserves the previous complete snapshot')
}


console.log('\nextension host: atomic recovery transfer and legacy purge')
{
  const db = hostStore.idbAdapter(EXPECTED_DB + '-host-atomic-test')
  let clock = Date.now()
  let seq = 0
  const deps = { db, now: () => ++clock, txid: () => 'host-test-' + String(++seq).padStart(8, '0') }
  const path = '/docs/A.bento.html', other = '/docs/B.bento.html'
  const encode = (v: string) => hostStore.toB64(new TextEncoder().encode(v))
  const read = async (path: string, name = 'recovery') => hostStore.get(path, { name }, deps)
  const set = (path: string, name: string, v: string) => hostStore.set(path, { name, data: encode(v) }, deps)
  ok((await set(path, 'recovery', 'old committed recovery')).ok, 'real host adapter commits initial recovery')
  ok((await set(other, 'recovery', 'other document')).ok && (await set(path, 'memberkey', 'member key')).ok,
    'other document and member key stored')
  const tx = 'pending-host-0001'
  ok((await hostStore.put(path, { name: 'recovery', tx, i: 0, data: encode('staged plaintext') }, deps)).ok,
    'pending transfer staged but not committed')
  const old = await read(path)
  ok(old.found && new TextDecoder().decode(hostStore.fromB64(old.inline)) === 'old committed recovery',
    'legacy read returns the committed value during transfer')
  // Simulate abandoned chunk from a much older extension build.
  const sep = String.fromCharCode(0)
  const orphan = ['c', path, 'recovery', 'orphan-old-0001', '000000'].join(sep)
  await db.put(orphan, encode('orphan plaintext'))
  ok((await hostStore.remove(path, { name: 'recovery' }, deps)).ok, 'legacy delete commits atomically')
  const prefix = kind => [kind, path, 'recovery', ''].join(sep)
  ok(!(await read(path)).found && (await db.range(prefix('c'), prefix('c') + '\uffff')).length === 0 &&
    (await db.range(prefix('t'), prefix('t') + '\uffff')).length === 0, 'no committed, pending or orphan plaintext chunks remain')
  ok((await hostStore.put(path, { name: 'recovery', tx, i: 1, data: encode('late') }, deps)).reason === 'gone',
    'late noninitial chunk cannot recreate a cancelled transfer')
  ok(!(await hostStore.commit(path, { name: 'recovery', tx, n: 1 }, deps)).ok,
    'late commit cannot resurrect deleted recovery')
  ok((await read(other)).found && (await read(path, 'memberkey')).found, 'purge leaves other partitions and member keys untouched')
  ok((await set(path, 'recovery', 'new recovery after unseal')).ok, 'fresh legacy transfer can start after deletion')
  // Atomic adapter must roll back all writes on callback failure.
  const key = 'rollback-probe'
  let aborted = false
  try {
    await db.atomic(async tr => { await tr.put(key, 'not committed'); throw Error('interrupt') })
  } catch { aborted = true }
  ok(aborted && await db.get(key) === null, 'failed host transaction rolls back writes and rejects')
  const race = 'pending-host-0002'
  await hostStore.put(path, { name: 'recovery', tx: race, i: 0, data: encode('racing commit') }, deps)
  await Promise.all([
    hostStore.commit(path, { name: 'recovery', tx: race, n: 1 }, deps),
    hostStore.remove(path, { name: 'recovery' }, deps),
  ])
  ok(!(await read(path)).found && (await db.range(prefix('c'), prefix('c') + '\uffff')).length === 0,
    'concurrent commit and purge cannot leave committed or staged bytes')
}


console.log('\nextension host: generation-bound reusable recovery chunks')
{
  const db = hostStore.idbAdapter(EXPECTED_DB + '-host-delta-test')
  let clock = Date.now(), seq = 0
  const deps = { db, now: () => ++clock, txid: () => 'delta-test-' + String(++seq).padStart(8, '0'),
    gone: async () => 'unknown', fileBlockHash: async () => null }
  const path = '/docs/delta.bento.html', other = '/docs/other.bento.html'
  const enc = (v: string) => hostStore.toB64(new TextEncoder().encode(v))
  const dec = (v: string) => new TextDecoder().decode(hostStore.fromB64(v))
  const status = () => hostStore.recoveryStatus(path, {}, deps)
  const begin = (expected, parts) => hostStore.beginRecovery(path, { expected, parts }, deps)
  const stage = (tx, i, v) => hostStore.stageRecovery(path, { tx, i, data: enc(v) }, deps)
  const commit = tx => hostStore.commitRecovery(path, { tx }, deps)
  const read = async (p = path) => {
    const m = await hostStore.get(p, { name: 'recovery' }, deps)
    if (!m.found) return null
    if (m.inline !== undefined) return dec(m.inline)
    const chunks = []
    for (let i = 0; i < m.n; i++) {
      const c = await hostStore.chunk(p, { name: 'recovery', tx: m.tx, i }, deps)
      if (!c.ok) throw Error('legacy chunk read failed: ' + c.reason)
      chunks.push(dec(c.data))
    }
    return chunks.join('')
  }
  const mediaA = 'A'.repeat(1_000_000), mediaB = 'B'.repeat(1_000_000)
  const initial = await begin(null, [{ size: 4 }, { size: mediaA.length }, { size: mediaB.length }])
  ok(initial.ok && initial.size === 2_000_004, 'initial full transfer reserves a bounded manifest')
  ok((await stage(initial.tx, 0, 'meta')).ok, 'metadata staged')
  ok((await commit(initial.tx)).reason === 'incomplete' && await read() === null, 'partial transfer is invisible')
  ok((await stage(initial.tx, 1, mediaA)).ok && (await stage(initial.tx, 2, mediaB)).ok, 'initial media staged')
  const first = await commit(initial.tx)
  ok(first.ok && await read() === 'meta' + mediaA + mediaB, 'legacy byte reader reconstructs exact initial value')
  const st = await status()
  ok(st.generation === first.generation && st.sizes.join() === '4,1000000,1000000', 'status exposes generation and lengths only')
  let generation = first.generation
  let refPuts = 0, refReads = 0, refChars = 0
  const nativePut = IDBObjectStore.prototype.put, nativeGet = IDBObjectStore.prototype.get
  IDBObjectStore.prototype.put = function(value, key) {
    if (typeof key === 'string' && key.startsWith('r' + String.fromCharCode(0))) { refPuts++; refChars += value.length }
    return nativePut.call(this, value, key)
  }
  IDBObjectStore.prototype.get = function(key) {
    if (typeof key === 'string' && key.startsWith('r' + String.fromCharCode(0))) refReads++
    return nativeGet.call(this, key)
  }
  try {
    for (let i = 0; i < 8; i++) {
      const next = await begin(generation, [{ size: 4 }, { reuse: 1 }, { reuse: 2 }])
      if (!next.ok || !(await stage(next.tx, 0, 'edit')).ok) throw Error('delta staging failed')
      const result = await commit(next.tx)
      if (!result.ok) throw Error('delta commit failed')
      generation = result.generation
    }
    ok(refPuts === 8 && refChars === 64 && refReads === 0,
      'eight metadata edits write only eight 4-byte chunks (64 base64 chars), zero reads or writes of unchanged media')
  } finally { IDBObjectStore.prototype.put = nativePut; IDBObjectStore.prototype.get = nativeGet }
  ok(await read() === 'edit' + mediaA + mediaB, 'legacy get/chunk still returns complete updated value')
  ok((await begin(first.generation, [{ size: 1 }])).reason === 'conflict', 'stale expected generation rejected')
  ok((await begin(generation, [{ reuse: 99 }])).reason === 'bad reuse', 'invalid reuse index rejected')
  ok((await begin(generation, Array.from({ length: 90 }, () => ({ size: hostStore.CHUNK })))).reason === 'too large',
    'recovery byte budget enforced')
  const replacement = await begin(generation, [{ size: 3 }, { reuse: 2 }])
  ok((await stage(replacement.tx, 0, 'bad!')).reason === 'bad size', 'wrong staged byte length rejected')
  ok((await stage(replacement.tx, 1, 'x')).reason === 'bad chunk', 'reused chunk cannot be overwritten')
  ok((await stage(replacement.tx, 0, 'new')).ok, 'replacement metadata staged')
  const replaced = await commit(replacement.tx)
  ok(replaced.ok && await read() === 'new' + mediaB, 'replacement and deletion publish coherent value')
  const prefix = ['r', path, 'recovery', ''].join(String.fromCharCode(0))
  ok((await db.range(prefix, prefix + '\uffff')).length === 2, 'unreferenced media and obsolete metadata reclaimed')
  const pending = await begin(replaced.generation, [{ size: 4 }, { reuse: 1 }])
  await stage(pending.tx, 0, 'wait')
  ok((await hostStore.abortRecovery(path, { tx: pending.tx }, deps)).ok && await read() === 'new' + mediaB,
    'abort preserves committed generation')
  const competing = await begin(replaced.generation, [{ size: 4 }])
  const newer = await begin(replaced.generation, [{ size: 4 }])
  ok((await stage(competing.tx, 0, 'late')).reason === 'gone', 'new begin cancels prior staged generation')
  await stage(newer.tx, 0, 'next')
  const gone = await hostStore.remove(path, { name: 'recovery' }, deps)
  ok(gone.ok && await read() === null && (await db.range(prefix, prefix + '\uffff')).length === 0,
    'legacy deletion purges committed and staged reusable chunks')
  ok((await commit(newer.tx)).reason === 'gone' && (await begin(replaced.generation, [{ size: 1 }])).reason === 'conflict' &&
    (await begin(null, [{ size: 1 }])).reason === 'conflict', 'purge generation fence rejects delayed initial and stale writers')
  const empty = await status()
  const fresh = await begin(empty.generation, [{ size: 3 }])
  await stage(fresh.tx, 0, 'abc')
  ok((await commit(fresh.tx)).ok && await read() === 'abc', 'explicit new generation can recover after deletion')
  const freshStatus = await status()
  const cancelled = await begin(freshStatus.generation, [{ size: 3 }])
  await stage(cancelled.tx, 0, 'old')
  ok((await hostStore.set(path, { name: 'recovery', data: enc('legacy') }, deps)).ok &&
    await read() === 'legacy' && (await commit(cancelled.tx)).reason === 'gone',
    'legacy full replacement retires delta data and cancels pending transfer')
  ok((await db.range(prefix, prefix + '\uffff')).length === 0, 'legacy full replacement leaves no reusable chunk records')
  ok((await hostStore.beginRecovery(other, { expected: null, parts: [{ reuse: 0 }] }, deps)).reason === 'bad reuse',
    'reusable references cannot name a different partition')
  // Expiry checks inside a transaction, including a transfer without a head.
  const stale = await hostStore.beginRecovery(other, { expected: null, parts: [{ size: 3 }] }, deps)
  await hostStore.stageRecovery(other, { tx: stale.tx, i: 0, data: enc('old') }, deps)
  clock += 2 * 3600 * 1000
  await hostStore.gc(deps)
  ok((await hostStore.commitRecovery(other, { tx: stale.tx }, deps)).reason === 'gone', 'expired staged transfer swept')
}


console.log('\nextension host: carry and GC lifecycle races')
{
  const db = hostStore.idbAdapter(EXPECTED_DB + '-host-lifecycle-test')
  const DAY = 86400000
  let clock = Date.now(), seq = 0
  const old = '/docs/old.bento.html', moved = '/docs/moved.bento.html'
  const sep = String.fromCharCode(0)
  const key = (...parts) => parts.join(sep)
  const enc = (v: string) => hostStore.toB64(new TextEncoder().encode(v))
  const dec = (v: string) => new TextDecoder().decode(hostStore.fromB64(v))
  const deps = { db, now: () => clock, txid: () => 'lifecycle-' + String(++seq).padStart(8, '0'),
    gone: async (p: string) => p === old ? 'gone' : 'unknown',
    fileBlockHash: async (_p: string) => 'file-hash' }
  const status = p => hostStore.recoveryStatus(p, {}, deps)
  const update = async (p, expected, text) => {
    const b = await hostStore.beginRecovery(p, { expected, parts: [{ size: text.length }] }, deps)
    if (!b.ok) throw Error('begin failed: ' + b.reason)
    if (!(await hostStore.stageRecovery(p, { tx: b.tx, i: 0, data: enc(text) }, deps)).ok) throw Error('stage failed')
    const c = await hostStore.commitRecovery(p, { tx: b.tx }, deps)
    if (!c.ok) throw Error('commit failed')
    return c.generation
  }
  const read = async p => {
    const h = await hostStore.get(p, { name: 'recovery' }, deps)
    return h.found ? dec(h.inline) : null
  }
  await db.put(key('h', old), { hash: 'file-hash', at: clock })
  const first = await update(old, null, 'old revision')
  // Change the source during the asynchronous grant probe. The originally
  // chosen generation must not authorize carrying a different generation.
  let refreshed
  const race = await hostStore.carry(moved, { ...deps, gone: async p => {
    if (p === old) { clock++; refreshed = await update(old, first, 'new revision'); return 'gone' }
    return 'unknown'
  } })
  ok(!race.carried && await read(old) === 'new revision' && await read(moved) === null,
    'carry refuses a source generation changed during grant probe')
  const staged = await hostStore.beginRecovery(old, { expected: refreshed, parts: [{ size: 4 }] }, deps)
  await hostStore.stageRecovery(old, { tx: staged.tx, i: 0, data: enc('wait') }, deps)
  const carried = await hostStore.carry(moved, deps)
  ok(carried.carried === old && await read(moved) === 'new revision' && await read(old) === null,
    'committed reusable recovery follows the moved file once')
  ok((await hostStore.commitRecovery(old, { tx: staged.tx }, deps)).reason === 'gone' &&
    (await hostStore.beginRecovery(old, { expected: refreshed, parts: [{ size: 1 }] }, deps)).reason === 'conflict',
    'move cancels source staging and fences stale source writes')
  ok((await db.range(key('r', old, 'recovery', ''), key('r', old, 'recovery', '') + '\uffff')).length === 0 &&
    await db.get(key('h', old)) === null, 'move leaves no old reusable plaintext or provenance')
  ok(!(await hostStore.carry('/docs/second.bento.html', deps)).carried, 'same source cannot carry twice')
  // A destination purge during the grant check must not be undone by carry.
  const source2 = '/docs/source2.bento.html', target2 = '/docs/target2.bento.html'
  await db.put(key('h', source2), { hash: 'file-hash-2', at: clock })
  await update(source2, null, 'private')
  const purgedRace = await hostStore.carry(target2, { ...deps, fileBlockHash: async () => 'file-hash-2',
    gone: async p => { if (p === source2) { await hostStore.remove(target2, { name: 'recovery' }, deps); return 'gone' } return 'unknown' } })
  ok(!purgedRace.carried && await read(target2) === null && await read(source2) === 'private',
    'carry cannot repopulate a destination purged during selection')
  // Refresh an aged gone-file candidate during GC's grant probe.
  const gpath = '/docs/gc.bento.html'
  const g = await update(gpath, null, 'before gc')
  clock += 10 * DAY
  const sweep = await hostStore.gc({ ...deps, gone: async p => {
    if (p === gpath) { await update(gpath, g, 'refreshed during gc'); return 'gone' }
    return 'unknown'
  } })
  ok(!sweep.some(x => x.path === gpath) && await read(gpath) === 'refreshed during gc',
    'GC preserves refreshed recovery')
  // Orphans are key-scanned, not decoded/read; live and staged refs survive.
  const current = await status(gpath)
  const stage = await hostStore.beginRecovery(gpath, { expected: current.generation, parts: [{ size: 4 }] }, deps)
  await hostStore.stageRecovery(gpath, { tx: stage.tx, i: 0, data: enc('next') }, deps)
  const orphan = key('r', gpath, 'recovery', 'orphan-0000', '000000')
  await db.put(orphan, enc('orphan'))
  const nativeGet = IDBObjectStore.prototype.get
  let reads = 0
  IDBObjectStore.prototype.get = function(k) {
    if (typeof k === 'string' && k.startsWith('r' + sep)) reads++
    return nativeGet.call(this, k)
  }
  try { await hostStore.gc({ ...deps, gone: async () => 'unknown' }) }
  finally { IDBObjectStore.prototype.get = nativeGet }
  ok(reads === 0 && await db.get(orphan) === null, 'GC removes orphan reusable chunks without reading media values')
  ok((await hostStore.commitRecovery(gpath, { tx: stage.tx }, deps)).ok && await read(gpath) === 'next',
    'GC preserves live staging')
}


console.log('\nstable editor recovery chunk layout and client')
{
  const doc = { docId: 'chunk-editor', title: 'quotes " and emoji 😃', collab: { key: 'PRIVATE' },
    slides: [{ id: 's', html: 'line\nwith slash \\ and lone surrogate \ud800' }],
    assets: { a: 'data:image/png;base64,' + 'A'.repeat(3_000_000),
      b: 'quote " slash \\ emoji 😃 line\n lone \ud800', c: 'C'.repeat(2_000_000) } }
  const db = hostStore.idbAdapter(EXPECTED_DB + '-editor-chunks-test')
  let seq = 0
  const path = '/docs/editor.bento.html'
  const deps = { db, now: () => Date.now(), txid: () => 'editor-chunks-' + String(++seq).padStart(8, '0') }
  let sent = 0, mediaSent = 0, aborts = 0, sealed = false
  const transport: RecoveryChunkTransport = {
    begin: (expected, parts) => hostStore.beginRecovery(path, { expected, parts }, deps),
    stage: (tx, i, bytes) => { sent += bytes.length; if (bytes.length >= 500000) mediaSent += bytes.length
      return hostStore.stageRecovery(path, { tx, i, data: hostStore.toB64(bytes) }, deps) },
    commit: tx => hostStore.commitRecovery(path, { tx }, deps),
    abort: tx => { aborts++; return hostStore.abortRecovery(path, { tx }, deps) },
  }
  const read = async () => {
    const m = await hostStore.get(path, { name: 'recovery' }, deps)
    if (!m.found) throw Error('missing recovery')
    const chunks = []
    if (m.inline !== undefined) chunks.push(hostStore.fromB64(m.inline))
    else for (let i = 0; i < m.n; i++) {
      const c = await hostStore.chunk(path, { name: 'recovery', tx: m.tx, i }, deps)
      if (!c.ok) throw Error('missing chunk')
      chunks.push(hostStore.fromB64(c.data))
    }
    const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let pos = 0
    for (const c of chunks) { all.set(c, pos); pos += c.length }
    return JSON.parse(new TextDecoder().decode(all))
  }
  const at = Date.now()
  const p = planRecoveryChunks(doc, at, null)!
  const r = await transferRecoveryChunks(transport, p, () => sealed)
  if (r.kind !== 'stored') throw Error('first transfer failed: ' + r.kind)
  let base = r.base
  const expected = ({ collab, ...content }) => content
  const snapshot = await read()
  ok(snapshot.at === at && snapshot.docId === doc.docId &&
    JSON.stringify(JSON.parse(snapshot.json)) === JSON.stringify(expected(doc)), 'legacy double-JSON wire preserves all content, Unicode, escaping and omits collaboration state')
  sent = mediaSent = 0
  for (let i = 0; i < 8; i++) {
    doc.slides[0].html = 'changed revision ' + i
    const plan = planRecoveryChunks(doc, at + i + 1, base.generation, base)!
    const result = await transferRecoveryChunks(transport, plan, () => sealed)
    if (result.kind !== 'stored') throw Error('delta transfer failed: ' + result.kind)
    base = result.base
  }
  ok(mediaSent === 0 && sent < 20000, 'eight editor-side metadata edits send no unchanged large asset payloads')
  ok(JSON.stringify(JSON.parse((await read()).json)) === JSON.stringify(expected(doc)), 'legacy reader recovers latest edited revision')
  const originalAssets = doc.assets
  const changed = { ...doc, assets: { c: originalAssets.c, b: 'changed 😃', d: 'new' } }
  const change = planRecoveryChunks(changed, at + 10, base.generation, base)!
  const result = await transferRecoveryChunks(transport, change, () => sealed)
  if (result.kind !== 'stored') throw Error('asset change failed')
  base = result.base
  ok(JSON.stringify(JSON.parse((await read()).json)) === JSON.stringify(expected(changed)), 'reordered, replaced, added and removed assets restore correctly')
  const stale = planRecoveryChunks(changed, at + 11, r.base.generation, r.base)!
  ok((await transferRecoveryChunks(transport, stale, () => sealed)).kind === 'conflict', 'stale base does not silently retry or fall back')
  const noMatch = planRecoveryChunks(changed, at + 11, base.generation, r.base)!
  ok(noMatch.parts.every(p => 'size' in p), 'base from a different generation cannot reuse chunks')
  const sealPlan = planRecoveryChunks(changed, at + 12, base.generation, base)!
  const sealing: RecoveryChunkTransport = { ...transport, stage: async (...args) => {
    const out = await transport.stage(...args); sealed = true; return out
  }}
  ok((await transferRecoveryChunks(sealing, sealPlan, () => sealed)).kind === 'sealed' && aborts > 0,
    'seal during transfer cancels staging without publishing')
  sealed = false
  ok(JSON.stringify(JSON.parse((await read()).json)) === JSON.stringify(expected(changed)), 'aborted transfer preserves committed snapshot')
  ok((await transferRecoveryChunks({ ...transport, begin: async () => ({ ok: false, reason: 'unsupported' }) }, sealPlan, () => false)).kind === 'unsupported',
    'unsupported transport distinguished from refusal')
  ok((await transferRecoveryChunks({ ...transport, begin: async () => ({ ok: false, reason: 'too large' }) }, sealPlan, () => false)).kind === 'refused',
    'host refusal does not become unsupported')
  ok((await transferRecoveryChunks({ ...transport, begin: async () => { throw Error('timeout') } }, sealPlan, () => false)).kind === 'unanswered',
    'ambiguous failure is not a successful write')
  const absent = planRecoveryChunks({ docId: 'absent', title: 'A' }, at, null)!
  const empty = planRecoveryChunks({ docId: 'empty', title: 'E', assets: {} } as any, at, null)!
  const smallJSON = plan => JSON.parse(JSON.parse([...plan.fresh.values()].map(b => new TextDecoder().decode(b)).join('')).json)
  ok(!Object.hasOwn(smallJSON(absent), 'assets') && Object.hasOwn(smallJSON(empty), 'assets'), 'absent and empty assets are distinct')
  ok(planRecoveryChunks({ docId: 'bad', title: 'bad', assets: { x: 1 } } as any, at, null) === null, 'unsupported asset shape rejected')
}
console.log('\n141 MB synthetic deck stable chunk plan')
{
  const doc = { docId: 'large-chunks', title: 'big deck',
    slides: Array.from({ length: 1487 }, (_, i) => ({ id: 's' + i, html: 'x'.repeat(4000) })),
    assets: Object.fromEntries(Array.from({ length: 135 }, (_, i) => ['asset-' + i, 'A'.repeat(999_996) + String(i).padStart(4, '0')])) }
  const start = performance.now()
  const full = planRecoveryChunks(doc, 1, null)!
  ok(!!full && full.sizes.reduce((a,b) => a+b,0) >= 140_000_000 && full.sizes.every(n => n <= RECOVERY_CHUNK_BYTES),
    'large initial layout fits host limits and bounded messages')
  const base = full.accept('large-base')
  const initialBytes = full.sizes.reduce((a,b) => a+b,0)
  // Instrument direct asset string serialization; ordinary edits must not
  // stringify the unchanged values or materialize their encoded chunks.
  const original = JSON.stringify
  let mediaSerialized = 0
  JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
    if (typeof value === 'string' && value.length >= 1_000_000 && value.startsWith('AAAA')) mediaSerialized += value.length
    return Reflect.apply(original, JSON, [value, ...rest])
  }) as typeof JSON.stringify
  try {
    doc.slides[0].html = 'new text'
    const t = performance.now()
    const delta = planRecoveryChunks(doc, 2, base.generation, base)!
    const bytes = [...delta.fresh.values()].reduce((n,v) => n+v.length,0)
    ok(bytes < 7_000_000 && mediaSerialized === 0 && delta.parts.some(p => 'reuse' in p),
      'ordinary edit plans under 7 MB and serializes zero unchanged asset strings')
    console.log('  measured: initial ' + initialBytes + ' bytes, delta ' + bytes + ' bytes, ' +
      mediaSerialized + ' media chars serialized, delta plan ' + (performance.now()-t).toFixed(1) + ' ms; total fixture ' + (performance.now()-start).toFixed(1) + ' ms')
  } finally { JSON.stringify = original }
}


console.log('\nextension host: durable recovery seal latch')
{
  const dbName = EXPECTED_DB + '-host-seal-test'
  const db = hostStore.idbAdapter(dbName)
  let seq = 0
  const path = '/docs/sealed.bento.html', other = '/docs/other.bento.html'
  const deps = { db, now: () => Date.now(), txid: () => 'seal-test-' + String(++seq).padStart(8, '0'),
    gone: async () => 'unknown', fileBlockHash: async () => null }
  const enc = (s: string) => hostStore.toB64(new TextEncoder().encode(s))
  const put = (p, name, text) => hostStore.set(p, { name, data: enc(text) }, deps)
  const legacy = await put(path, 'recovery', 'legacy')
  ok(legacy.ok && (await put(path, 'memberkey', 'identity')).ok && (await put(other, 'recovery', 'other')).ok,
    'legacy recovery and unrelated data stored before seal')
  const base = await hostStore.recoveryStatus(path, {}, deps)
  const init = await hostStore.beginRecovery(path, { expected: base.generation, parts: [{ size: 7 }] }, deps)
  await hostStore.stageRecovery(path, { tx: init.tx, i: 0, data: enc('current') }, deps)
  const committed = await hostStore.commitRecovery(path, { tx: init.tx }, deps)
  ok(committed.ok, 'delta snapshot committed')
  const pending = await hostStore.beginRecovery(path, { expected: committed.generation, parts: [{ size: 4 }] }, deps)
  await hostStore.stageRecovery(path, { tx: pending.tx, i: 0, data: enc('next') }, deps)
  const legacyTx = 'old-tab-0001'
  await hostStore.put(path, { name: 'recovery', tx: legacyTx, i: 0, data: enc('old tab') }, deps)
  // Seal and commit are queued through the same IndexedDB store. Whatever
  // wins first, after the seal acknowledges there must be no recovery bytes.
  const [latched] = await Promise.all([
    hostStore.sealRecovery(path, { sealed: true }, deps),
    hostStore.commitRecovery(path, { tx: pending.tx }, deps),
  ])
  ok(latched.ok && !(await hostStore.get(path, { name: 'recovery' }, deps)).found,
    'atomic seal removes recovery even with a competing commit')
  const sep = String.fromCharCode(0)
  for (const kind of ['c', 't', 'r']) {
    const prefix = [kind, path, 'recovery', ''].join(sep)
    ok((await db.range(prefix, prefix + '\uffff')).length === 0, 'sealed purge removes ' + kind + ' records')
  }
  ok(await db.get(['q', path, 'recovery'].join(sep)) === null, 'sealed purge removes pending delta manifest')
  ok((await hostStore.recoveryStatus(path, {}, deps)).reason === 'sealed', 'sealed status refuses recovery')
  ok((await hostStore.beginRecovery(path, { expected: null, parts: [{ size: 1 }] }, deps)).reason === 'sealed',
    'new delta begin refused after seal')
  ok((await hostStore.stageRecovery(path, { tx: pending.tx, i: 0, data: enc('late') }, deps)).reason === 'sealed' &&
    (await hostStore.commitRecovery(path, { tx: pending.tx }, deps)).reason === 'sealed', 'late delta stage and commit refused')
  ok((await hostStore.put(path, { name: 'recovery', tx: legacyTx, i: 0, data: enc('late first') }, deps)).reason === 'sealed' &&
    (await hostStore.commit(path, { name: 'recovery', tx: legacyTx, n: 1 }, deps)).reason === 'sealed',
    'old tab first chunk and commit refused after seal')
  ok((await put(path, 'recovery', 'legacy late')).reason === 'sealed', 'legacy single-message recovery refused')
  ok((await hostStore.sealRecovery(path, { sealed: false }, deps)).reason === 'bad request', 'page cannot clear seal')
  await hostStore.remove(path, { name: 'recovery' }, deps)
  await hostStore.gc(deps)
  const restarted = { ...deps, db: hostStore.idbAdapter(dbName) }
  ok((await hostStore.recoveryStatus(path, {}, restarted)).reason === 'sealed' &&
    (await hostStore.set(path, { name: 'recovery', data: enc('after restart') }, restarted)).reason === 'sealed',
    'seal survives adapter restart, legacy delete and GC')
  ok((await hostStore.get(path, { name: 'memberkey' }, deps)).found &&
    (await hostStore.get(other, { name: 'recovery' }, deps)).found, 'seal leaves member key and other file recovery intact')
}


console.log('\nnegotiated autosave checkpoint integration')
{
  const db = hostStore.idbAdapter(EXPECTED_DB + '-autosave-integration-test')
  const path = '/docs/auto.bento.html'
  let seq = 0
  const deps = { db, now: () => Date.now(), txid: () => 'autosave-int-' + String(++seq).padStart(8, '0') }
  let sent = 0, legacyWrites = 0, probes = 0
  let fail: string | null = null
  let pause: Promise<void> | undefined
  const transport: RecoveryTransport = {
    status: async () => { probes++; if (pause) await pause
      if (fail === 'status') throw Error('unanswered')
      return hostStore.recoveryStatus(path, {}, deps) },
    begin: (expected, parts) => fail === 'conflict' ? Promise.resolve({ ok: false, reason: 'conflict' }) :
      hostStore.beginRecovery(path, { expected, parts }, deps),
    stage: (tx, i, bytes) => { sent += bytes.length
      return hostStore.stageRecovery(path, { tx, i, data: hostStore.toB64(bytes) }, deps) },
    commit: async tx => {
      if (fail === 'refused') return { ok: false, reason: 'quota' }
      const r = await hostStore.commitRecovery(path, { tx }, deps)
      if (fail === 'timeout') throw Error('reply lost after commit')
      return r
    },
    abort: tx => hostStore.abortRecovery(path, { tx }, deps),
  }
  class TestHost extends ExtensionBackend {
    recoveryTransport() { return transport }
    async set() { legacyWrites++; return 'refused' as const }
    async get(name: 'recovery' | 'memberkey') {
      const h = await hostStore.get(path, { name }, deps)
      if (!h.found) return null
      if (h.inline !== undefined) return hostStore.fromB64(h.inline)
      const all = new Uint8Array(h.size)
      let at = 0
      for (let i = 0; i < h.n; i++) {
        const c = await hostStore.chunk(path, { name, tx: h.tx, i }, deps)
        if (!c.ok) throw Error('missing chunk')
        const bytes = hostStore.fromB64(c.data)
        all.set(bytes, at); at += bytes.length
      }
      return all
    }
    async delete(name: 'recovery' | 'memberkey') { return (await hostStore.remove(path, { name }, deps)).ok }
  }
  const globals = globalThis as any
  const previousHost = globals.__bentoHost
  const host = new TestHost()
  resetDocStoreForTest(host)
  globals.__bentoHost = { ops: ['store', 'recovery-delta-v1'] }
  const doc = { docId: 'auto-delta-fixture', title: 'initial', assets: { media: 'A'.repeat(2_000_000) },
    collab: { key: 'private' } }
  try {
    ok(await putRecovery(doc) && sent > 2_000_000, 'negotiated autosave commits full initial recovery')
    sent = 0
    doc.title = 'edit'
    ok(await putRecovery(doc) && sent < 1000, 'ordinary autosave uses cached generation and transfers metadata only')
    const snap = await getRecovery(doc.docId)
    ok(!!snap && JSON.parse(snap.json).title === 'edit' && !snap.json.includes('private'), 'legacy reader sees updated snapshot without secrets')
    sent = 0
    doc.title = 'paired'
    ok(await checkpointRecovery(doc, true) && sent < 1000, 'paired checkpoint keeps incremental host recovery')
    const version = (await listVersions(doc.docId))[0]
    const recovered = await getRecovery(doc.docId)
    ok(!!version && !!recovered && version.at === recovered.at &&
      JSON.stringify(JSON.parse(version.json)) === JSON.stringify(JSON.parse(recovered.json)), 'paired version matches committed recovery revision')
    fail = 'conflict'
    ok(!(await putRecovery(doc)), 'conflict is not acknowledged')
    fail = null
    sent = 0
    ok(await putRecovery(doc) && sent > 2_000_000, 'conflict invalidates cached chunk references')
    fail = 'timeout'
    ok(!(await putRecovery(doc)), 'lost commit reply is not reported as saved')
    fail = null
    sent = 0
    ok(await putRecovery(doc) && sent > 2_000_000, 'unknown commit outcome forces full fresh plan')
    fail = 'refused'
    const count = (await listVersions(doc.docId)).length
    ok(!(await checkpointRecovery(doc, true)) && (await listVersions(doc.docId)).length === count,
      'refusal does not write a paired plaintext version')
    fail = null
    let resume!: () => void
    pause = new Promise<void>(r => { resume = r })
    const pending = putRecovery(doc)
    ok(!(await putRecovery(doc)), 'overlapping checkpoint cannot supersede local in-flight transfer')
    await clearRecovery(doc.docId)
    resume()
    pause = undefined
    ok(!(await pending) && !(await hostStore.get(path, { name: 'recovery' }, deps)).found,
      'clear invalidates checkpoint awaiting host probe')
    sent = 0
    ok(await putRecovery(doc) && sent > 2_000_000, 'checkpoint after clear starts from full plan')
    fail = 'status'
    ok(!(await putRecovery(doc)), 'failed status does not write recovery')
    fail = null
    ok(legacyWrites === 0 && probes >= 9, 'negotiated failures never fall back to legacy transfer')
    const local = await new Promise<any>((res, rej) => {
      const openReq = indexedDB.open(EXPECTED_DB, 1)
      openReq.onsuccess = () => {
        const d = openReq.result
        const t = d.transaction('recovery', 'readonly')
        const req = t.objectStore('recovery').get(doc.docId)
        req.onsuccess = () => res(req.result)
        req.onerror = () => rej(req.error)
        t.oncomplete = () => d.close()
      }
      openReq.onerror = () => rej(openReq.error)
    })
    ok(local === undefined, 'negotiated failures never fall back to shared-origin recovery')
  } finally {
    resetDocStoreForTest(null)
    if (previousHost === undefined) delete globals.__bentoHost; else globals.__bentoHost = previousHost
  }
}


console.log('\nversion retention and key-only purge')
{
  const docId = 'version-scan-fixture'
  const other = 'version-scan-other'
  const db = await open(EXPECTED_DB, 1)
  const legacy = await open(LEGACY, 1)
  const seed = async (database: IDBDatabase, rows: any[]) => {
    await new Promise<void>((resolve, reject) => {
      const t = database.transaction('versions', 'readwrite')
      for (const row of rows) t.objectStore('versions').add(row)
      t.oncomplete = () => resolve()
      t.onabort = () => reject(t.error)
    })
  }
  const content = 'A'.repeat(1_000_000)
  const row = (id: string, at: number, title: string) => ({ docId: id, at, title, json: content })
  // Deliberately insert older timestamps after newer ones: the primary key
  // alone is not a valid ordering for retention after a system clock jump.
  const now = Date.now()
  const rows = Array.from({ length: 18 }, (_, i) => row(docId, now - (18 - i) * 1000, 'v' + i))
  await seed(db, [...rows, row(other, now, 'other')])
  let counts = 0, valueScans = 0, keyScans = 0
  const p = IDBIndex.prototype
  const originalCount = p.count, originalCursor = p.openCursor, originalKeyCursor = p.openKeyCursor
  p.count = function(...args) { if (this.name === 'docId') counts++; return originalCount.apply(this, args) }
  p.openCursor = function(...args) { if (this.name === 'docId') valueScans++; return originalCursor.apply(this, args) }
  p.openKeyCursor = function(...args) { if (this.name === 'docId') keyScans++; return originalKeyCursor.apply(this, args) }
  try {
    await addVersion({ docId, title: 'v18', assets: { image: content } } as any)
    ok(counts === 1 && valueScans === 0, 'nineteenth version prunes without opening any body cursor')
    await addVersion({ docId, title: 'v19', assets: { image: content } } as any)
    ok(counts === 2 && valueScans === 0, 'twentieth version also loads no old bodies')
    // An older wall-clock timestamp with a newer primary key must be
    // discarded, rather than evicting a newer snapshot by insertion order.
    await seed(db, [row(docId, now - 100_000, 'clock-jump')])
    await addVersion({ docId, title: 'latest', assets: { image: content } } as any)
    ok(counts === 3 && valueScans === 1, 'over-cap retention opens one value scan')
    const kept = await listVersions(docId)
    ok(kept.length === 20 && kept.some(v => v.title === 'latest') &&
      !kept.some(v => v.title === 'clock-jump' || v.title === 'v0'),
      'timestamp-based eviction preserves the newest twenty despite clock jump')
    await seed(legacy, [row(docId, now, 'legacy plaintext'), row(other, now, 'legacy other')])
    const before = valueScans
    setEncryptionPassword('version-purge-test')
    try { await clearVersions(docId) } finally { setEncryptionPassword(null) }
    ok(valueScans === before && keyScans === 2, 'sealed current and legacy purge use only key cursors')
    ok((await listVersions(docId)).length === 0 && (await listVersions(other)).length === 1,
      'current purge removes only target document')
    const legacyRows = await readAll(legacy, 'versions')
    ok(!legacyRows.some(v => v.docId === docId) && legacyRows.some(v => v.docId === other),
      'legacy purge removes only target document')
  } finally {
    p.count = originalCount; p.openCursor = originalCursor; p.openKeyCursor = originalKeyCursor
    db.close(); legacy.close()
  }
}

console.log('\nmetadata-only timeline and selected restore')
{
  const docId = 'lazy-version-history'
  const other = 'lazy-version-other'
  const body = 'A'.repeat(1_000_000)
  for (let i = 0; i < 20; i++) await addVersion({ docId, title: 'v' + i, assets: { image: body } } as any)
  await addVersion({ docId: other, title: 'unrelated' })
  const old = await listVersions(docId)
  const rows = await listVersionSummaries(docId)
  ok(rows.length === 20 && rows.every((v, i) => v.id === old[i].id && v.at === old[i].at),
    'summary preserves exact ordering and keys of legacy timeline')
  ok(rows.every(v => !Object.hasOwn(v, 'json')) && JSON.stringify(rows).length < 2000,
    'twenty-version timeline retains descriptors only, not twenty document bodies')
  const selected = rows[7]
  const read = await readVersion(docId, selected.id)
  ok(!!read && read.json === old[7].json, 'selected read returns exact legacy body')
  ok(await readVersion(other, selected.id) === null, 'selected read refuses other-document key')
  ok(await readVersion(docId, Number.MAX_SAFE_INTEGER) === null, 'missing version is not substituted')
  await clearVersions(docId)
  ok(await readVersion(docId, selected.id) === null, 'pruned version cannot be restored from stale row')
  const unrelated = (await listVersionSummaries(other))[0]
  setEncryptionPassword('lazy-version-seal')
  try {
    ok((await listVersionSummaries(other)).length === 0, 'sealed timeline returns no descriptors')
    ok(await readVersion(other, unrelated.id) === null, 'sealed selected read returns no body')
  } finally { setEncryptionPassword(null) }
}

console.log('\natomic version insertion and retention')
{
  const docId = 'atomic-version-fixture'
  const other = 'atomic-version-other'
  const db = await open(EXPECTED_DB, 1)
  const now = Date.now()
  const seed = async () => {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction('versions', 'readwrite')
      const s = t.objectStore('versions')
      for (let i = 0; i < 20; i++) s.add({
        docId, at: now - 100000 + i, title: 'old-' + i, json: '{}',
      })
      s.add({ docId: other, at: now, title: 'other', json: '{}' })
      t.oncomplete = () => resolve()
      t.onabort = () => reject(t.error)
    })
  }
  await seed()
  const before = await listVersions(docId)
  const p = IDBDatabase.prototype
  const originalTx = p.transaction
  let writes = 0
  p.transaction = function(...args) {
    const [names, mode] = args
    if (mode === 'readwrite' && (names === 'versions' || Array.isArray(names) && names.includes('versions'))) writes++
    return originalTx.apply(this, args)
  }
  const os = IDBObjectStore.prototype
  const originalDelete = os.delete
  let evictionReached = false
  os.delete = function(key) {
    const req = originalDelete.call(this, key)
    if (this.name === 'versions') {
      evictionReached = true
      req.addEventListener('success', () => this.transaction.abort(), { once: true })
    }
    return req
  }
  try {
    await addVersion({ docId, title: 'interrupted' })
    ok(evictionReached, 'abort injection reaches eviction after insertion')
    ok(writes === 1, 'version insertion and eviction use one readwrite transaction')
    const after = await listVersions(docId)
    ok(JSON.stringify(after) === JSON.stringify(before), 'eviction abort rolls back new version and preserves every old version')
  } finally {
    os.delete = originalDelete
    p.transaction = originalTx
  }
  // Independently reset the fixture so a regression does not contaminate
  // the successful/concurrent checks on the old base.
  await clearVersions(docId)
  await clearVersions(other)
  await seed()
  await Promise.all([
    addVersion({ docId, title: 'new-a' }),
    addVersion({ docId, title: 'new-b' }),
  ])
  const kept = await listVersions(docId)
  ok(kept.length === 20 && kept.some(v => v.title === 'new-a') && kept.some(v => v.title === 'new-b') &&
    !kept.some(v => v.title === 'old-0' || v.title === 'old-1'),
    'concurrent inserts keep the newest twenty')
  ok((await listVersions(other)).length === 1, 'atomic eviction preserves other documents')
  db.close()
}

console.log('\nnegotiated recovery read authority and observed seal cleanup')
{
  const id = 'observed-seal-origin-fixture', other = 'observed-seal-origin-other'
  const current = await open(EXPECTED_DB, 1), legacy = await open(LEGACY, 1)
  const row = (docId: string) => ({ docId, title: 'origin fixture', at: Date.now(), json: '{}' })
  const seed = (db: IDBDatabase) => new Promise<void>((resolve, reject) => {
    const t = db.transaction(['recovery', 'versions'], 'readwrite')
    for (const docId of [id, other]) {
      t.objectStore('recovery').put(row(docId))
      t.objectStore('versions').add(row(docId))
    }
    t.oncomplete = () => resolve()
    t.onabort = () => reject(t.error)
  })
  await seed(current); await seed(legacy)
  let mode = 'absent', hostReads = 0, bodyReads = 0, keyScans = 0
  const transport: RecoveryTransport = {
    status: async () => mode === 'sealed' ? { ok: false, reason: 'sealed' } :
      mode === 'unknown' ? { ok: false, reason: 'recovery file state unknown' } :
      mode === 'timeout' ? { ok: false, reason: 'timeout' } :
      { ok: true, generation: null, sizes: null },
    begin: async () => ({ ok: false, reason: 'unused' }),
    stage: async () => ({ ok: false, reason: 'unused' }),
    commit: async () => ({ ok: false, reason: 'unused' }),
    abort: async () => ({ ok: true }),
  }
  class OriginHost extends ExtensionBackend {
    recoveryTransport() { return transport }
    async get() {
      hostReads++
      if (mode === 'error') throw Error('unanswered')
      if (mode === 'mismatch') return new TextEncoder().encode(JSON.stringify(row(other)))
      return null
    }
  }
  const host = new OriginHost(), globals = globalThis as any, previous = globals.__bentoHost
  resetDocStoreForTest(host)
  globals.__bentoHost = { ops: ['store', 'recovery-delta-v1'] }
  const os = IDBObjectStore.prototype, idx = IDBIndex.prototype
  const originalGet = os.get, originalAll = os.getAll, originalCursor = idx.openCursor, originalKey = idx.openKeyCursor
  os.get = function(...args) { if (this.name === 'recovery') bodyReads++; return originalGet.apply(this, args) }
  os.getAll = function(...args) { if (['recovery', 'versions'].includes(this.name)) bodyReads++; return originalAll.apply(this, args) }
  idx.openCursor = function(...args) { if (this.name === 'docId') bodyReads++; return originalCursor.apply(this, args) }
  idx.openKeyCursor = function(...args) { if (this.name === 'docId') keyScans++; return originalKey.apply(this, args) }
  try {
    for (const state of ['absent', 'mismatch', 'error', 'unknown', 'timeout']) {
      mode = state
      ok(await getRecovery(id) === null, 'negotiated host ' + state + ' never falls back to origin recovery')
    }
    ok(hostReads === 3 && bodyReads === 0 && keyScans === 0,
      'unknown or absent host state does not read or purge local snapshots')
    mode = 'sealed'
    ok(await getRecovery(id) === null && hostReads === 3 && bodyReads === 0 && keyScans === 2,
      'confirmed host seal refuses recovery and purges both origin databases by keys')
    await seed(current); await seed(legacy)
    const before = keyScans
    ok(!(await putRecovery({ docId: id, title: 'stale' })) && keyScans === before + 2 && bodyReads === 0,
      'sealed checkpoint status purges both origin databases without capturing or loading snapshot bodies')
  } finally {
    os.get = originalGet; os.getAll = originalAll
    idx.openCursor = originalCursor; idx.openKeyCursor = originalKey
    resetDocStoreForTest(null)
    if (previous === undefined) delete globals.__bentoHost; else globals.__bentoHost = previous
  }
  for (const [name, db] of [['current', current], ['legacy', legacy]] as const) {
    const recovery = await readAll(db, 'recovery'), versions = await readAll(db, 'versions')
    ok(!recovery.some(v => v.docId === id) && !versions.some(v => v.docId === id) &&
      recovery.some(v => v.docId === other) && versions.some(v => v.docId === other),
      name + ' seal purge removes only the observed document recovery and versions')
    db.close()
  }
}

console.log('\nnegotiated version-history authorization')
{
  const id = 'version-authority-fixture', other = 'version-authority-other'
  const current = await open(EXPECTED_DB, 1), legacy = await open(LEGACY, 1)
  const seed = (db: IDBDatabase) => new Promise<number>((resolve, reject) => {
    const t = db.transaction(['recovery', 'versions'], 'readwrite')
    let key = 0
    for (const docId of [id, other]) {
      const row = { docId, title: 'authority fixture', at: Date.now(), json: '{"title":"fixture"}' }
      t.objectStore('recovery').put(row)
      const req = t.objectStore('versions').add(row)
      if (docId === id) req.onsuccess = () => { key = Number(req.result) }
    }
    t.oncomplete = () => resolve(key)
    t.onabort = () => reject(t.error)
  })
  const key = await seed(current)
  await seed(legacy)
  let mode = 'plain', probes = 0, flipAfter = 0, captured = 0
  const transport: RecoveryTransport = {
    status: async () => {
      probes++
      if (flipAfter && probes >= flipAfter) mode = 'sealed'
      if (mode === 'plain') return { ok: true, generation: null, sizes: null }
      if (mode === 'throw') throw Error('fixture unavailable')
      return { ok: false, reason: mode === 'sealed' ? 'sealed' : 'recovery file state unknown' }
    },
    begin: async () => ({ ok: false, reason: 'unused' }),
    stage: async () => ({ ok: false, reason: 'unused' }),
    commit: async () => ({ ok: false, reason: 'unused' }),
    abort: async () => ({ ok: true }),
  }
  class VersionHost extends ExtensionBackend {
    recoveryTransport() { return transport }
  }
  const host = new VersionHost(), globals = globalThis as any, previous = globals.__bentoHost
  resetDocStoreForTest(host)
  globals.__bentoHost = { ops: ['store', 'recovery-delta-v1'] }
  const doc = { docId: id, title: 'new version', get assets() { captured++; return { media: 'A'.repeat(1000) } } }
  const os = IDBObjectStore.prototype, ix = IDBIndex.prototype
  const origGet = os.get, origCursor = ix.openCursor, origAdd = os.add
  let reads = 0, writes = 0
  os.get = function(...args) { if (this.name === 'versions') reads++; return origGet.apply(this, args) }
  ix.openCursor = function(...args) { if (this.name === 'docId') reads++; return origCursor.apply(this, args) }
  os.add = function(...args) { if (this.name === 'versions') writes++; return origAdd.apply(this, args) }
  try {
    ok((await listVersionSummaries(id)).some(v => v.id === key) && (await readVersion(id, key))?.docId === id,
      'authorized host permits ordinary timeline and selected version')
    await addVersion(doc)
    ok(captured > 0 && writes === 1, 'authorized version capture remains available')
    const before = { captured, reads, writes }
    for (const state of ['unknown', 'throw']) {
      mode = state
      await addVersion(doc)
      ok((await listVersions(id)).length === 0 && (await listVersionSummaries(id)).length === 0 &&
        await readVersion(id, key) === null, 'inconclusive host ' + state + ' refuses all version access')
    }
    ok(captured === before.captured && reads === before.reads && writes === before.writes,
      'inconclusive host avoids version capture and body reads')
    ok((await readAll(current, 'versions')).some(v => v.id === key) &&
      (await readAll(legacy, 'versions')).some(v => v.docId === id),
      'inconclusive host leaves origin history intact')
    mode = 'plain'
    flipAfter = probes + 2
    ok(await readVersion(id, key) === null,
      'seal observed after selected-version read suppresses its result')
    flipAfter = 0
    mode = 'sealed'
    const beforeSeal = { captured, reads, writes }
    await addVersion(doc)
    ok((await listVersions(id)).length === 0 && (await listVersionSummaries(id)).length === 0 &&
      await readVersion(id, key) === null && captured === beforeSeal.captured &&
      reads === beforeSeal.reads && writes === beforeSeal.writes,
      'confirmed seal denies independent version capture and reads without touching bodies')
    for (const [name, db] of [['current', current], ['legacy', legacy]] as const) {
      const recovery = await readAll(db, 'recovery'), versions = await readAll(db, 'versions')
      ok(!recovery.some(v => v.docId === id) && !versions.some(v => v.docId === id) &&
        recovery.some(v => v.docId === other) && versions.some(v => v.docId === other),
        name + ' version access seal purges scoped rows only')
    }
  } finally {
    os.get = origGet; ix.openCursor = origCursor; os.add = origAdd
    resetDocStoreForTest(null)
    if (previous === undefined) delete globals.__bentoHost; else globals.__bentoHost = previous
    current.close(); legacy.close()
  }
}

console.log('\nnegotiated streaming autosave authority')
{
  const id = 'stream-autosave-fixture', other = 'stream-autosave-other'
  const doc = { docId: id, title: 'stream fixture', assets: { media: 'A'.repeat(3200001) } }
  const plan = planRecoveryChunks(doc, 1797033600000, null)!
  const generation = 'stream-fixture-0001'
  const pieces = plan.sizes.map((_, i) => plan.fresh.get(i)!)
  const bytes = new Uint8Array(Buffer.concat(pieces))
  const current = await open(EXPECTED_DB, 1), legacy = await open(LEGACY, 1)
  for (const db of [current, legacy]) {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(['recovery', 'versions'], 'readwrite')
      for (const docId of [id, other]) {
        const row = { docId, title: 'origin fixture', at: 1, json: '{}' }
        t.objectStore('recovery').put(row)
        t.objectStore('versions').add(row)
      }
      t.oncomplete = () => resolve()
      t.onabort = () => reject(t.error)
    })
  }
  const globals = globalThis as any, previous = globals.__bentoHost
  const advertise = () => { globals.__bentoHost = { ops: ['store', 'recovery-delta-v1', 'recovery-stream-read-v1'] } }
  let mode = 'plain', probes = 0, reads = 0, assembled = 0
  const transport: RecoveryTransport = {
    status: async () => {
      probes++
      if (mode === 'final-seal' && probes === 2) return { ok: false, reason: 'sealed' }
      if (mode === 'final-change' && probes === 2) return { ok: true, generation: 'replacement-0002', sizes: plan.sizes }
      if (mode === 'legacy') return { ok: true, generation, sizes: null }
      return { ok: true, generation, sizes: plan.sizes }
    },
    begin: async () => ({ ok: false, reason: 'unused' }),
    stage: async () => ({ ok: false, reason: 'unused' }),
    commit: async () => ({ ok: false, reason: 'unused' }),
    abort: async () => ({ ok: true }),
  }
  class StreamHost extends ExtensionBackend {
    recoveryTransport() { return transport }
    recoveryPartReader() {
      return { readPart: async (_generation: string, i: number, _size: number) => {
        reads++
        if (i === 1) {
          if (mode === 'unknown') return { ok: false as const, reason: 'recovery file state unknown' }
          if (mode === 'part-seal') return { ok: false as const, reason: 'sealed' }
          if (mode === 'capability-loss') globals.__bentoHost = { ops: ['store', 'recovery-delta-v1'] }
          if (mode === 'store-change') resetDocStoreForTest(null)
          if (mode === 'local-seal') setEncryptionPassword('stream-fixture-only')
        }
        return { ok: true as const, bytes: pieces[i] }
      } }
    }
    async get() { assembled++; return bytes }
  }
  const host = new StreamHost()
  const run = async (state: string) => {
    mode = state; probes = reads = assembled = 0
    resetDocStoreForTest(host); advertise()
    try { return await getRecovery(id) }
    finally { if (state === 'local-seal') setEncryptionPassword(null) }
  }
  try {
    const held = await run('plain')
    ok(held?.docId === id && JSON.parse(held.json).assets.media === doc.assets.media &&
      probes === 2 && reads === pieces.length && assembled === 0,
      'autosave chooses bounded pinned streaming and never assembles whole host value')
    for (const state of ['unknown', 'capability-loss', 'store-change', 'local-seal', 'final-change', 'legacy']) {
      ok(await run(state) === null && assembled === 0, 'streaming autosave refuses without downgrade: ' + state)
    }
    for (const db of [current, legacy]) {
      ok((await readAll(db, 'recovery')).some(v => v.docId === id) &&
        (await readAll(db, 'versions')).some(v => v.docId === id), 'inconclusive streaming result leaves origin rows intact')
    }
    ok(await run('final-seal') === null && assembled === 0, 'final host seal suppresses streaming autosave result')
    for (const db of [current, legacy]) {
      const recovery = await readAll(db, 'recovery'), versions = await readAll(db, 'versions')
      ok(!recovery.some(v => v.docId === id) && !versions.some(v => v.docId === id) &&
        recovery.some(v => v.docId === other) && versions.some(v => v.docId === other),
        'final streaming seal purges only matching document origin rows')
    }
    ok(await run('part-seal') === null && assembled === 0, 'midstream seal refuses without assembled fallback')
  } finally {
    resetDocStoreForTest(null)
    if (previous === undefined) delete globals.__bentoHost; else globals.__bentoHost = previous
    current.close(); legacy.close()
  }
}

console.log('\ndeferred recovery encoding')
{
  const doc = { docId: 'deferred-fixture', title: 'before 🚀', assets: {
    media: 'A'.repeat(3200001) + '🚀\\\n"\ud800', other: '☃',
  }, slides: [{ notes: 'original' }] }
  const eager = planRecoveryChunks(doc, 123, null)!
  const lazy = planRecoveryChunks(doc, 123, null, undefined, 'deferred')!
  ok(lazy.fresh.size === 0 && lazy.deferred?.size === eager.fresh.size &&
    JSON.stringify(lazy.parts) === JSON.stringify(eager.parts) &&
    JSON.stringify(lazy.sizes) === JSON.stringify(eager.sizes),
    'deferred planner retains no encoded fresh chunk arrays and preserves exact manifest')
  const captured = new Map([...eager.fresh].map(([i,b]) => [i, Buffer.from(b)]))
  doc.title = 'after'; doc.assets.media = 'different'; doc.slides[0].notes = 'changed'
  let staged = 0, commits = 0, aborts = 0, exact = true, encodes = 0
  let cancelled = false
  const originalEncode = TextEncoder.prototype.encode
  const transport: RecoveryChunkTransport = {
    begin: async () => ({ ok: true, tx: 'deferred-test-001', size: lazy.sizes.reduce((a,b) => a+b,0) }),
    stage: async (_tx, i, bytes) => {
      staged++
      exact &&= Buffer.from(bytes).equals(captured.get(i)!)
      return { ok: true }
    },
    commit: async () => { commits++; return { ok: true, generation: 'deferred-test-001' } },
    abort: async () => { aborts++; return { ok: true } },
  }
  TextEncoder.prototype.encode = function(input) { encodes++; return originalEncode.call(this,input) }
  try {
    const result = await transferRecoveryChunks(transport, lazy, () => cancelled)
    ok(result.kind === 'stored' && exact && staged === captured.size && encodes === staged && commits === 1,
      'deferred transfer encodes only at stage and preserves synchronously captured bytes after mutation')
    if (result.kind === 'stored') {
      const next = planRecoveryChunks({ ...doc, assets: { media: 'A'.repeat(3200001) + '🚀\\\n"\ud800', other: '☃' } },
        124, result.base.generation, result.base, 'deferred')!
      ok(next.parts.some(p => 'reuse' in p) && next.fresh.size === 0 &&
        (next.deferred?.size ?? Infinity) < captured.size,
        'deferred checkpoint retains generation-bound asset reuse')
    }
    staged = commits = encodes = 0
    const cancelledTransfer = await transferRecoveryChunks({
      ...transport,
      stage: async (...args) => {
        const reply = await transport.stage(...args)
        cancelled = true
        return reply
      },
    }, lazy, () => cancelled)
    ok(cancelledTransfer.kind === 'sealed' && staged === 1 && encodes === 1 && commits === 0 && aborts === 1,
      'deferred transfer cancels before encoding the next part and aborts staging')
  } finally { TextEncoder.prototype.encode = originalEncode }
}

console.log('\nbounded ASCII asset encoding')
{
  const cap = Math.floor(RECOVERY_CHUNK_BYTES / 3)
  const media = 'data:image/png;base64,' + 'A'.repeat(cap * 2 + 1)
  const doc = { docId: 'bounded-ascii-fixture', title: 'quote " and 🚀', assets: {
    media, empty: '', punctuation: ' !#$%&()*+,-./09:;<=>?@AZ[]^_' + String.fromCharCode(96) + 'az{|}~',
    before: 'B'.repeat(cap - 5), boundary: 'C'.repeat(cap - 4),
    split: 'D'.repeat(cap - 3), after: 'E'.repeat(cap - 2),
    escaped: 'F"\\\n\u0000🚀\ud800\u007f',
  } }
  const eager = planRecoveryChunks(doc, 123, null, undefined, 'eager')!
  const original = JSON.stringify
  let wholeMediaQuotes = 0, escapedQuotes = 0
  JSON.stringify = function(value, ...args) {
    if (value === media) wholeMediaQuotes++
    if (value === doc.assets.escaped) escapedQuotes++
    return original.apply(JSON, [value, ...args] as any)
  } as typeof JSON.stringify
  let bounded: ReturnType<typeof planRecoveryChunks>
  try { bounded = planRecoveryChunks(doc, 123, null, undefined, 'bounded-ascii') }
  finally { JSON.stringify = original }
  ok(!!bounded && wholeMediaQuotes === 0 && escapedQuotes > 0 &&
    bounded.fresh.size === eager.fresh.size && !bounded.deferred,
    'bounded ASCII planner bypasses whole media JSON escaping but retains eager bytes and general escaping')
  const equal = !!bounded && JSON.stringify(bounded.parts) === JSON.stringify(eager.parts) &&
    JSON.stringify(bounded.sizes) === JSON.stringify(eager.sizes) &&
    [...eager.fresh].every(([i, bytes]) => {
      const actual = bounded!.fresh.get(i)
      return actual && Buffer.from(actual).equals(Buffer.from(bytes))
    })
  ok(equal, 'ASCII fast path preserves exact chunk boundaries and bytes including split escape quotes and Unicode fallback')
  if (bounded) {
    const base = eager.accept('ascii-base-0001')
    const next = planRecoveryChunks({ ...doc, title: 'edited' }, 124, base.generation, base, 'bounded-ascii')!
    const reference = planRecoveryChunks({ ...doc, title: 'edited' }, 124, base.generation, base, 'eager')!
    ok(next.parts.some(p => 'reuse' in p) && JSON.stringify(next.parts) === JSON.stringify(reference.parts) &&
      [...reference.fresh].every(([i, bytes]) => Buffer.from(next.fresh.get(i)!).equals(Buffer.from(bytes))),
      'bounded ASCII planner preserves reference reuse across encoding modes')
  }
}

console.log(`\n[${APP}] ${checks - failures}/${checks} checks passed`)
if (failures) process.exit(1)
