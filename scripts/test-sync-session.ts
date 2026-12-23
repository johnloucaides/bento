#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The bento-sync SESSION layer — the bridge between the CRDT engine and a
// running editor.
//
//   node scripts/test-sync-session.ts
//
// WHY THIS EXISTS, AND WHY NOW. crdt.ts has 45,000 checks behind it. The
// session layer — the differ hook, the shadow, presence, catch-up, the empty
// document repair — had NONE, and it is about to be moved into the kernel and
// parameterized for a second and third app. Moving untested code across a seam
// is how behaviour changes without anyone noticing, so this pins the behaviour
// FIRST, against the implementation as it shipped, and the same rig is then run
// against the kernelized one.
//
// Nothing here is a mock of the session. It drives the REAL SyncSession over
// the REAL Store through a REAL BroadcastChannel — two sessions in one process
// are exactly two tabs of one document, which is the transport that ships and
// is always on. Only `window` is shimmed, because the session reaches for
// `window.setTimeout` and a `beforeunload` listener; every other API it uses
// (localStorage through kernel/src/storage.ts) already degrades safely when
// absent, which is why this runs in node at all.

// ---- the browser surface the session expects -------------------------------
// Deliberately thin: three timer functions and an event listener. If this shim
// ever has to grow, that is a signal the session picked up a dependency the
// kernel should not have.
const listeners: Record<string, Array<() => void>> = {};
(globalThis as unknown as { window: unknown }).window = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (h: number) => clearTimeout(h),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (h: number) => clearInterval(h),
  addEventListener: (ev: string, fn: () => void) => { (listeners[ev] ??= []).push(fn); },
};
// A document with a mutable `hidden` and captured visibilitychange handlers, so
// the rig can background/foreground a tab and fire the event the session listens
// for. The session uses document only for these two things (presence away + the
// visibility beat).
const visHandlers: Array<() => void> = [];
const fakeDoc = {
  hidden: false,
  addEventListener: (ev: string, fn: () => void) => { if (ev === 'visibilitychange') visHandlers.push(fn); },
};
(globalThis as unknown as { document: unknown }).document = fakeDoc;
/** background/foreground every tab and fire visibilitychange, as a browser does */
const setHidden = (h: boolean) => { fakeDoc.hidden = h; for (const fn of visHandlers) fn(); };

// App source is written for Vite and imports without file extensions; Node
// needs help resolving those. Registered BEFORE the dynamic imports below —
// which is why they are dynamic.
const { register } = await import('node:module');
register('./lib/ts-resolve-hooks.mjs', import.meta.url);

const { Store } = await import('../slides/src/store.ts');
const { SyncSession, assetsToOffload } = await import('../slides/src/sync/session.ts');
const { newDoc, emptySlide } = await import('../slides/src/model.ts');
const { SYNC_V } = await import('../kernel/src/sync/crdt.ts');
const { FROM_LIVE, keepLiveIdentity, CAP_FIELDS, withoutCaps, COLLAB_READER_KEEP, collabForReader, COLLAB_INVITE_KEEP, collabForInvite, COLLAB_ROTATE_KEEP, carryThroughRotation } = await import('../kernel/src/docfields.ts');

let failures = 0, checks = 0;
function ok(cond: boolean, msg: string) {
  checks++;
  if (!cond) { failures++; console.log(`  FAIL  ${msg}`); } else console.log(`  ok    ${msg}`);
}
const H = (s: string) => console.log(`\n=== ${s} ===`);

/** the session debounces its differ by 90ms; settle generously past that */
const settle = (ms = 260) => new Promise(r => setTimeout(r, ms));

type AnyStore = InstanceType<typeof Store>;
type AnySession = InstanceType<typeof SyncSession>;

/** Two tabs of ONE document — the same docId, so they share a channel. */
function tabs(): { a: AnyStore; b: AnyStore; sa: AnySession; sb: AnySession; close: () => void } {
  const doc = newDoc();
  doc.docId = `rig-${Math.random().toString(36).slice(2, 10)}`;
  // newDoc() gives a bare deck; the session's interesting paths are about
  // ELEMENTS (text merging, stale selection), so put some there.
  doc.slides = [
    { ...emptySlide(), id: 's1', elements: [
      { id: 'e1', type: 'text', x: 100, y: 100, w: 600, h: 120, html: 'Title here' },
      { id: 'e2', type: 'shape', shape: 'rect', x: 100, y: 300, w: 200, h: 200, fill: '#8FA3BF' },
    ] },
    { ...emptySlide(), id: 's2', elements: [
      { id: 'e3', type: 'text', x: 100, y: 100, w: 600, h: 120, html: 'Second slide' },
    ] },
  ] as never;
  const a = new Store(JSON.parse(JSON.stringify(doc)));
  const b = new Store(JSON.parse(JSON.stringify(doc)));
  const sa = new SyncSession(a);
  const sb = new SyncSession(b);
  return { a, b, sa, sb, close: () => { sa.stop?.(); sb.stop?.(); } };
}

console.log('bento-sync — the session layer\n');

H('a local edit reaches the other tab');
{
  const { a, b, close } = tabs();
  a.commit(() => { a.doc.title = 'Renamed in tab A'; });
  await settle();
  ok(b.doc.title === 'Renamed in tab A',
    `the title crossed the channel (got ${JSON.stringify(b.doc.title)})`);
  close();
}

H('edits flow both ways, and each tab keeps its own view state');
{
  const { a, b, close } = tabs();
  a.commit(() => { a.doc.slides[0].notes = 'from A'; });
  await settle();
  b.commit(() => { b.doc.title = 'from B'; });
  await settle();
  ok(b.doc.slides[0].notes === 'from A' && a.doc.title === 'from B',
    'both edits landed on both replicas');
  // view state is per-tab and must never be synced
  b.currentIndex = 0;
  b.selection = ['x'];
  await settle(120);
  ok(a.selection.length === 0, "one tab's selection does not become the other's");
  close();
}

H('the document event fires on the receiving tab');
{
  // The whole integration claim is "remote ops re-emit the store events the
  // editor already listens to, so no editor rewrites". If that stops being
  // true the canvas silently stops repainting on remote edits.
  const { a, b, close } = tabs();
  let docEvents = 0;
  b.on('doc', () => { docEvents++; });
  a.commit(() => { a.doc.title = 'repaint me'; });
  await settle();
  ok(docEvents > 0, `the receiving store emitted 'doc' (${docEvents} time(s))`);
  ok(b.dirty, 'and the receiving tab is marked dirty, so the change can be saved');
  close();
}

H('concurrent edits to one text element merge');
{
  const { a, b, close } = tabs();
  const el = a.doc.slides[0].elements.find(e => e.type === 'text');
  if (!el) { ok(false, 'fixture has a text element'); }
  else {
    const id = el.id;
    a.commit(() => { const e = a.doc.slides[0].elements.find(x => x.id === id)!; e.html = 'Hello'; });
    await settle();
    // now both edit the SAME element without seeing each other first
    a.commit(() => { const e = a.doc.slides[0].elements.find(x => x.id === id)!; e.html = 'Hello world'; });
    b.commit(() => { const e = b.doc.slides[0].elements.find(x => x.id === id)!; e.html = 'Well, Hello'; });
    await settle(400);
    const ha = a.doc.slides[0].elements.find(x => x.id === id)!.html;
    const hb = b.doc.slides[0].elements.find(x => x.id === id)!.html;
    ok(ha === hb, `the two tabs agree on the text (${JSON.stringify(ha)} vs ${JSON.stringify(hb)})`);
  }
  close();
}

H('presence');
{
  const { a, b, sa, sb, close } = tabs();
  await settle(150);
  const seen = () => sa.peers().map(p => p.actor);
  ok(seen().includes(sb.actor), `tab A sees tab B as a peer (${seen().length} peer(s))`);
  b.currentIndex = 0;
  b.emit('current');
  await settle(150);
  const peer = sa.peers().find(p => p.actor === sb.actor);
  ok(!!peer && typeof peer.slide === 'string', 'and knows which slide that peer is on');
  ok(!!peer?.color, 'a peer carries a colour, so the UI can label them');
  close();
}

H('an emptied deck heals');
{
  // The race this repairs: two tabs each delete the last slides. The merge can
  // land on a deck with NO slides, which the editor cannot render.
  const { a, b, close } = tabs();
  a.commit(() => { a.doc.slides.splice(0, a.doc.slides.length); });
  await settle(400);
  ok(a.doc.slides.length >= 1, `tab A is not left with an empty deck (${a.doc.slides.length} slide(s))`);
  ok(b.doc.slides.length >= 1, `nor is tab B (${b.doc.slides.length} slide(s))`);
  ok(a.currentIndex < a.doc.slides.length, 'and the current index is in range');
  close();
}

H('a stale selection is dropped on the receiving tab');
{
  const { a, b, close } = tabs();
  const el = a.doc.slides[0].elements[0];
  b.selection = [el.id];
  a.commit(() => { a.doc.slides[0].elements = a.doc.slides[0].elements.filter(e => e.id !== el.id); });
  await settle(400);
  ok(!b.selection.includes(el.id),
    'an element deleted elsewhere leaves no dangling id selected');
  close();
}

// ---------------------------------------------------------------------------
// THE SEAM. The same kernel session, bound to a completely different app.
//
// This is what the move was for, and it is the only part that could not have
// been written before it. bento/type is flat where slides is nested, its text
// is on the parent, its store has one listener list instead of five events,
// and it has no dirty flag — so if the session had kept ANY slides assumption,
// it would surface here rather than in the seven sections above.
// ---------------------------------------------------------------------------
const { Store: TypeStore } = await import('../type/src/store.ts');
const { SyncSession: TypeSession } = await import('../type/src/sync/session.ts');
const { emptyDoc } = await import('../type/src/model.ts');

function typeTabs() {
  const doc = emptyDoc();
  doc.docId = `rig-type-${Math.random().toString(36).slice(2, 10)}`;
  doc.body = [
    { id: 'p1', kind: 'para', text: 'The parties agree as follows.' },
    { id: 'p2', kind: 'para', text: 'Payment is due within 30 days.' },
  ];
  const a = new TypeStore(JSON.parse(JSON.stringify(doc)));
  const b = new TypeStore(JSON.parse(JSON.stringify(doc)));
  const sa = new TypeSession(a, () => ({ block: 'p1' }));
  const sb = new TypeSession(b, () => ({ block: 'p2' }));
  return { a, b, sa, sb };
}

H('the same session drives bento/type');
{
  const { a, b } = typeTabs();
  a.commit(d => { d.body[0].text = 'The parties hereby agree as follows.'; });
  await settle();
  ok(b.doc.body[0].text === 'The parties hereby agree as follows.',
    `an edit in one document reaches the other (got ${JSON.stringify(b.doc.body[0].text)})`);
}

H('two people typing in one paragraph, over the live session');
{
  // The kernel change this whole line of work rests on, exercised end to end:
  // through the store, the differ, the debounce, a real channel, and back.
  const { a, b } = typeTabs();
  a.commit(d => { d.body[1].text = 'Payment is due within sixty (60) days.'; });
  b.commit(d => { d.body[1].text = 'Payment is due within 30 days of invoice.'; });
  await settle(500);
  const ta = a.doc.body[1].text, tb = b.doc.body[1].text;
  ok(ta === tb, `the two agree (${JSON.stringify(ta)})`);
  ok(ta.includes('sixty (60)') && ta.includes('of invoice'),
    'and BOTH edits survived — the token RGA is reachable through the session');
}

H('a remote edit does not land on the local undo stack');
{
  // Word-processor specific and easy to get wrong: ⌘Z means "undo what I
  // did". If a remote paragraph arrived as a commit, undo would revert a
  // colleague's work and redo would bring it back as if it were yours.
  const { a, b } = typeTabs();
  // CONTROL FIRST. `0 → 0` proves nothing if undoDepth never moves, so show
  // that a LOCAL edit does push a step before claiming a remote one does not.
  const start = b.undoDepth;
  b.commit(d => { d.body[0].text = 'Edited by me.'; });
  const afterLocal = b.undoDepth;
  ok(afterLocal > start, `a local edit pushes an undo step (${start} → ${afterLocal})`);
  await settle();

  a.commit(d => { d.body[1].text = 'Edited by the other person.'; });
  await settle();
  ok(b.doc.body[1].text === 'Edited by the other person.', 'the remote edit arrived');
  ok(b.undoDepth === afterLocal,
    `and added nothing to this person's undo stack (${afterLocal} → ${b.undoDepth})`);
}

H('an emptied document heals with a paragraph, not a slide');
{
  const { a } = typeTabs();
  a.commit(d => { d.body.splice(0, d.body.length); });
  await settle(400);
  ok(a.doc.body.length >= 1, `the document still has a block (${a.doc.body.length})`);
  ok(a.doc.body[0]?.kind === 'para' && a.doc.body[0]?.text === '',
    'and it is an empty paragraph — somewhere to put the caret');
}

H('a photo-heavy deck snapshot fits under the relay frame ceiling (assets travel as blobs)');
{
  // A snapshot that inlined the whole asset table blew past the relay ceiling
  // and was refused 'too-large' — on a deck where no single photo is over the
  // per-image limit. snapshot() must apply diffDoc's rule: drop inline assets
  // over BLOB_INLINE_MAX (they go as blobs), keep the blob refs.
  const MAX_FRAME = 1_900_000;       // server/sync-worker/src/worker.js
  const BLOB_INLINE_MAX = 64 * 1024; // kernel/src/sync/crdt.ts
  // The relay measures the WIRE frame, not the doc JSON: online.ts seals the
  // payload as base64(iv ‖ AES-GCM(JSON)), which is ~4/3 the JSON size — the
  // reason a 1.57 MB deck (under MAX_FRAME as JSON) produced a ~2.1 MB frame
  // and was refused. Model that expansion so the ceiling comparison is real.
  const frameBytes = (jsonLen: number) => Math.ceil((jsonLen + 12 + 16) / 3) * 4; // 12B iv + 16B GCM tag
  const doc = newDoc();
  doc.docId = `rig-photo-${Math.random().toString(36).slice(2, 8)}`;
  const hero = 'data:image/jpeg;base64,' + 'A'.repeat(1_500_000); // one photo, over MAX_FRAME on its own
  const small = 'data:image/png;base64,' + 'B'.repeat(1000);      // under BLOB_INLINE_MAX, stays inline
  (doc as unknown as { assets: Record<string, string> }).assets = { hero, small };
  // offload has already run: the big asset carries a blob reference — what makes
  // dropping its inline bytes safe (the receiver rebuilds it from the blob).
  (doc as unknown as { blobs: Record<string, unknown> }).blobs =
    { hero: { key: 'k-hero', mime: 'image/jpeg', size: 1_100_000 } };
  const store = new Store(doc);
  const s = new SyncSession(store);
  const rawFrame = frameBytes(JSON.stringify(store.doc).length);
  const snap = s.snapshot();
  const leanFrame = frameBytes(JSON.stringify(snap.doc).length);
  ok(rawFrame > MAX_FRAME, `negative control: the FULL doc's frame is over the ceiling (${rawFrame} B > ${MAX_FRAME})`);
  ok(leanFrame < MAX_FRAME, `the stripped snapshot's frame fits under MAX_FRAME (${leanFrame} B)`);
  const snapAssets = (snap.doc as unknown as { assets?: Record<string, string> }).assets ?? {};
  ok(!('hero' in snapAssets), 'the large inline asset is dropped from the snapshot (it travels as a blob)');
  ok(snapAssets.small === small, 'a small inline asset is kept inline');
  const snapBlobs = (snap.doc as unknown as { blobs?: Record<string, { key: string }> }).blobs ?? {};
  ok(snapBlobs.hero?.key === 'k-hero', 'the blob reference is kept, so the receiver materialises it via resolveBlobs');
  ok((store.doc as unknown as { assets: Record<string, string> }).assets.hero === hero,
    'the local store keeps the full asset — only the snapshot copy is stripped');

  // pending-upload count: what the editor shows as "N pictures still uploading"
  ok(s.pendingBlobUploads() === 0, 'no pending uploads when every large asset already has a blob ref');
  (store.doc as unknown as { assets: Record<string, string> }).assets.hero2 =
    'data:image/jpeg;base64,' + 'C'.repeat(200_000); // large, no ref yet
  ok(s.pendingBlobUploads() === 1, 'a large asset without a blob ref counts as pending');

  // the snapshot discriminator: a refused snapshot carries snapshot:true, ops:0,
  // so the editor words it "the deck is too large" not "that change is too large"
  let last: { code: string; ops: number; permanent: boolean; snapshot?: boolean } | null = null;
  const un = s.onNotice((n) => { last = n as never; });
  s.refused('too-large', null, { snapshot: true });
  ok(last?.snapshot === true && last?.ops === 0 && last?.permanent === true,
    'a snapshot refusal emits { snapshot:true, ops:0, permanent:true }');
  un();
  s.stop?.();
}

// ---- a backgrounded tab is `away`, not gone, and beats on return -----------
H('presence: a hidden tab is away, and a return beats at once');
{
  const { sa, sb, close } = tabs();
  await settle(150);
  const aFromB = () => sb.peers().find(p => p.actor === sa.actor);
  setHidden(true); // browsers fire visibilitychange → the session beats
  await settle(150);
  ok(aFromB()?.away === true, 'a hidden tab is seen as away by its peer, not dropped');
  setHidden(false);
  await settle(150);
  ok(!aFromB()?.away, 'returning to the foreground clears away immediately (beat on visibilitychange)');
  close();
  setHidden(false);
}

// ---- a slow (throttled) beat is not swept before the TTL; a real leave is ---
// A backgrounded tab's timers throttle to ~once a minute; the sweep must not
// drop such a peer between beats. The clock is mocked so the peer's AGE is
// controlled, and the heartbeat is sped up so the sweep runs without a 75 s wait.
H('presence: a peer last seen 60s ago survives; 80s is swept');
{
  const win = (globalThis as unknown as { window: { setInterval: (fn: () => void, ms: number) => unknown } }).window;
  const realSI = win.setInterval;
  win.setInterval = (fn: () => void, ms: number) => realSI(fn, ms >= 1000 ? 30 : ms); // 5s heartbeat → 30ms
  const realNow = Date.now; let clock = 5_000_000; (Date as unknown as { now: () => number }).now = () => clock;
  try {
    const doc = newDoc(); doc.docId = `rig-ttl-${Math.random().toString(36).slice(2, 8)}`;
    const s = new Store(JSON.parse(JSON.stringify(doc)));
    const sess = new SyncSession(s);
    await settle(80); // sess attaches; sweep now runs every ~30ms
    const ch = new BroadcastChannel(`bento-sync-${doc.docId}`);
    // one peer beats ONCE and never again (throttled to silence), at clock=t0
    ch.postMessage({ t: 'p', a: 'ghost', pv: SYNC_V, p: { name: 'Ghost', color: '#8FA3BF', slide: 's1', sel: [] } });
    await settle(80);
    const hasGhost = () => sess.peers().some(p => p.actor === 'ghost');
    ok(hasGhost(), 'the peer is present after its single beat');
    clock += 60_000; // 60s later, no further beat
    await settle(120);
    ok(hasGhost(), 'a peer last seen 60s ago is NOT swept — the TTL clears the 60s hidden-tab throttle');
    clock += 20_000; // 80s total
    await settle(120);
    ok(!hasGhost(), 'a peer gone 80s IS swept — a real departure still clears');
    ch.close(); sess.stop?.();
  } finally {
    (Date as unknown as { now: () => number }).now = realNow;
    win.setInterval = realSI;
  }
}

// ---- cumulative offload: the inline total, not just per-asset size ---------
H('cumulative offload picks the largest inline assets when the total overflows');
{
  const K = 1024;
  // fifty 50 KB icons — none over 64 KB, but 2.5 MB inline together
  const icons = Array.from({ length: 50 }, (_, i) => ({ key: `i${i}`, len: 50 * K, offloadable: true }));
  const picks = assetsToOffload(icons, 64 * K, 256 * K);
  const left = icons.filter(e => !picks.has(e.key)).reduce((n, e) => n + e.len, 0);
  ok(picks.size > 0 && left <= 256 * K,
    `fifty 50 KB icons: enough offloaded to get inline under 256 KB (${picks.size} offloaded, ${(left / K) | 0} KB left)`);
  // per-asset rule still applies; small assets under the total stay inline
  const mixed = [{ key: 'big', len: 100 * K, offloadable: true }, { key: 's1', len: 10 * K, offloadable: true }, { key: 's2', len: 10 * K, offloadable: true }];
  const p2 = assetsToOffload(mixed, 64 * K, 256 * K);
  ok(p2.has('big') && !p2.has('s1') && !p2.has('s2'), 'one over-64 KB asset offloads; small ones under the total stay inline');
  // a deck under the total keeps everything inline — no needless offload
  const small = Array.from({ length: 4 }, (_, i) => ({ key: `s${i}`, len: 40 * K, offloadable: true }));
  ok(assetsToOffload(small, 64 * K, 256 * K).size === 0, 'a deck under the total keeps its assets inline');
  // a raw-SVG asset (not offloadable) is never picked, even when it pushes the total over
  const withSvg = [{ key: 'svg', len: 300 * K, offloadable: false }, { key: 'png', len: 200 * K, offloadable: true }];
  const p4 = assetsToOffload(withSvg, 64 * K, 256 * K);
  ok(!p4.has('svg') && p4.has('png'), 'a raw-SVG asset stays inline (nothing to blob); the offloadable one goes');
}

// A fork's offline contributions live only in its doc values + restored
// registers, never as replayable log ops. It snapshots them once at its own
// hello; a peer that joins LATER (a same-machine tab, over replay-less
// BroadcastChannel) misses that and never converges. The fork must re-send its
// snapshot to each genuinely new peer.
H('a fork re-sends its snapshot to a peer that joins later');
{
  // Build a saved FORK file: a shared doc, edited, with the CRDT state stamped
  // in (what an offline-edited copy carries on disk).
  const base = newDoc(); base.docId = `fork-${Math.random().toString(36).slice(2, 8)}`;
  (base as unknown as { collab: { room: string; key: string; on: boolean } }).collab = { room: 'r', key: 'k', on: true };
  const seed = new Store(JSON.parse(JSON.stringify(base)));
  const sseed = new SyncSession(seed);
  seed.commit(() => { seed.doc.title = 'forked offline'; });
  await settle();
  (sseed as unknown as { stampInto: (d: unknown) => void }).stampInto(seed.doc);
  sseed.stop?.();
  const forkFile = JSON.parse(JSON.stringify(seed.doc));
  ok(!!forkFile.collab?.sync, 'the saved fork carries a stamped CRDT state');

  // Open the fork; capture what it sends.
  const A = new Store(JSON.parse(JSON.stringify(forkFile)));
  const sA = new SyncSession(A);
  const sent: Array<{ t: string }> = [];
  sA.addTransport(() => ({ send: (f: { t: string }) => sent.push(f), close() {} }) as never);
  ok((sA as unknown as { carriesForkState: boolean }).carriesForkState === true,
    'a restored fork knows it carries un-logged state');

  const hello = (a: string) => (sA as unknown as { onFrame: (f: unknown) => void })
    .onFrame({ t: 'hello', a, vv: {}, p: {}, pv: SYNC_V });

  // a brand-new peer announces itself → the fork answers with a snapshot
  sent.length = 0;
  hello('late-tab');
  const snap = sent.find((f) => f.t === 'snap') as undefined | { doc: { title?: string } };
  ok(!!snap, 'the fork answers a new peer’s hello with a snapshot');
  ok(snap?.doc?.title === 'forked offline', 'the snapshot carries the fork’s content');

  // a repeat hello from a peer we already know must NOT re-snap
  sent.length = 0;
  hello('late-tab');
  ok(!sent.some((f) => f.t === 'snap'), 'a repeat hello from a known peer is not re-snapped');

  sA.stop?.();
}

H('a non-fork session does not snap new peers (log catch-up suffices)');
{
  const plain = newDoc(); plain.docId = `plain-${Math.random().toString(36).slice(2, 8)}`;
  const A = new Store(JSON.parse(JSON.stringify(plain)));
  const sA = new SyncSession(A);
  const sent: Array<{ t: string }> = [];
  sA.addTransport(() => ({ send: (f: { t: string }) => sent.push(f), close() {} }) as never);
  ok((sA as unknown as { carriesForkState: boolean }).carriesForkState === false,
    'a fresh adopt carries no fork state');
  sent.length = 0;
  (sA as unknown as { onFrame: (f: unknown) => void })
    .onFrame({ t: 'hello', a: 'peer2', vv: {}, p: {}, pv: SYNC_V });
  ok(!sent.some((f) => f.t === 'snap'), 'a non-fork does not snap; the op log catches peers up');
  sA.stop?.();
}

// Offline chain: A forks, B merges A's snapshot (so B holds that state only in
// registers), then C joins asking B. B must carry the fork onward — otherwise C,
// a third same-machine tab with no relay replay, never converges.
H('a merged-in fork is carried onward to a third tab (offline chain)');
{
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
  const docId = `chain-${Math.random().toString(36).slice(2, 8)}`;
  // A: build + open the fork
  const base = newDoc(); base.docId = docId;
  (base as unknown as { collab: { room: string; key: string; on: boolean } }).collab = { room: 'r', key: 'k', on: true };
  const seed = new Store(clone(base)); const sseed = new SyncSession(seed);
  seed.commit(() => { seed.doc.title = 'forked offline'; });
  await settle();
  (sseed as unknown as { stampInto: (d: unknown) => void }).stampInto(seed.doc);
  sseed.stop?.();
  const A = new Store(clone(seed.doc)); const sA = new SyncSession(A);
  const aSent: Array<{ t: string; doc?: unknown; state?: unknown }> = [];
  sA.addTransport(() => ({ send: (f: { t: string }) => aSent.push(f), close() {} }) as never);
  (sA as unknown as { onFrame: (f: unknown) => void }).onFrame({ t: 'hello', a: 'B', vv: {}, p: {}, pv: SYNC_V });
  const aSnap = aSent.find((f) => f.t === 'snap') as undefined | { doc: unknown; state: unknown };
  ok(!!aSnap, 'A offered its fork snapshot');
  sA.stop?.();

  // B: a pristine replica that MERGES A's snapshot (holds the state in registers)
  const pristine = newDoc(); pristine.docId = docId; pristine.title = 'original';
  const B = new Store(clone(pristine)); const sB = new SyncSession(B);
  const bSent: Array<{ t: string; doc?: { title?: string } }> = [];
  sB.addTransport(() => ({ send: (f: { t: string }) => bSent.push(f), close() {} }) as never);
  (sB as unknown as { applySnapshot: (d: unknown, s: unknown) => void }).applySnapshot(aSnap!.doc, aSnap!.state);
  ok(B.doc.title === 'forked offline', 'B merged the fork content');
  ok((sB as unknown as { carriesForkState: boolean }).carriesForkState === true,
    'B now carries the fork state onward');

  // C: a third tab joins later, asking B — B must re-snap it
  bSent.length = 0;
  (sB as unknown as { onFrame: (f: unknown) => void }).onFrame({ t: 'hello', a: 'C', vv: {}, p: {}, pv: SYNC_V });
  const bSnap = bSent.find((f) => f.t === 'snap') as undefined | { doc?: { title?: string } };
  ok(!!bSnap && bSnap.doc?.title === 'forked offline', 'B re-sends the fork to the third tab');
  sB.stop?.();
}

// A read-only live-viewer copy (store.commit is inert) must still show a
// relay-offloaded image. resolveBlobs used to materialise through store.commit,
// so the bytes never landed and the picture stayed blank; it now applies them
// the way a remote op does (mutate + emit), bypassing the app's read-only gate.
H('a read-only live viewer still materialises a relay-offloaded image (not via commit)');
{
  // the same-origin blob cache (so getBlob is cache-first and never needs the
  // network). Resolved from whichever app workspace has fake-indexeddb — the same
  // relative strategy the esbuild hook uses, because this rig runs DIRECT (no root
  // node_modules in CI, and the hook does not resolve bare package names). Set
  // BEFORE the first cache call, since blobs.ts memoises the DB handle on first use.
  {
    const { createRequire } = await import('node:module');
    const { pathToFileURL } = await import('node:url');
    let idbMod: { indexedDB: unknown } | undefined;
    for (const app of ['slides', 'type', 'spaces', 'dash']) {
      try {
        const req = createRequire(new URL(`../${app}/package.json`, import.meta.url));
        idbMod = await import(pathToFileURL(req.resolve('fake-indexeddb')).href);
        break;
      } catch { /* try the next app workspace */ }
    }
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = idbMod?.indexedDB;
  }
  const { blobKey, cachePut, encodeBlob, bytesToDataUri } = await import('../kernel/src/sync/blobs.ts');
  const rawKey = new Uint8Array(32).fill(7);
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const key = await blobKey(rawKey, bytes);
  // prime the cache as a same-machine peer would have written it — the cache
  // holds CIPHERTEXT (scripts/test-blobcache.ts) — and let the IDB write commit
  await cachePut(key, await encodeBlob(rawKey, bytes)); await settle(30);
  const doc = newDoc();
  doc.docId = `ro-${Math.random().toString(36).slice(2, 10)}`;
  (doc as unknown as { blobs: Record<string, { key: string; mime: string }> }).blobs = { hero: { key, mime: 'image/png' } };
  const store = new Store(JSON.parse(JSON.stringify(doc)));
  store.readOnly = true; // the whole point: user/app commits are no-ops here
  const sess = new SyncSession(store);
  // a transport that can reach a (fake) relay — supplies blobCreds; getBlob is
  // cache-first, so it returns the primed bytes without touching the network
  sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, blobCreds: () => ({ base: 'http://relay.test', room: 'r', tok: 't', rawKey }) } as never));
  // spy on emit to see the viewer was told to re-render, without knowing the app's event names
  const emitted: string[] = [];
  const origEmit = store.emit.bind(store);
  (store as unknown as { emit: (ev: string) => void }).emit = (ev: string) => { emitted.push(ev); return origEmit(ev); };
  emitted.length = 0;
  await (sess as unknown as { resolveBlobs: () => Promise<void> }).resolveBlobs();
  await settle(80);
  const got = (store.doc as unknown as { assets?: Record<string, string> }).assets?.hero;
  ok(got === bytesToDataUri(bytes, 'image/png'), 'the offloaded image lands in assets despite the read-only commit gate');
  ok(emitted.length > 0, 'a change event fired so the read-only viewer re-renders');
  sess.stop?.();
}

// Blob offload, one upload per asset. flush() runs offloadAssets after every
// local edit; before the single-flight latch, each flush that landed while a
// big asset's PUT was in flight HEAD-checked it (404, not stored yet) and PUT it
// AGAIN, so one picture became concurrent writes to one R2 key. R2 refuses
// those and the live relay answered with 500s (bursts of hundreds a minute,
// relay analytics 2026-11). A failed upload was also retried on every edit.
H('blob offload: one PUT per asset while edits keep flushing; failures back off; waits for the write ticket');
{
  const rawKey = new Uint8Array(32).fill(9);
  const big = 'data:image/png;base64,' + Buffer.from(new Uint8Array(90 * 1024).map((_, i) => (i * 31) & 0xff)).toString('base64');
  type Mode = 'ok' | 'fail';
  function fakeRelay(mode: Mode, putMs = 400) {
    const stored = new Set<string>();
    const st = { puts: 0, heads: 0, inFlight: 0, maxInFlight: 0 };
    const prev = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
      const key = new URL(String(input)).pathname.split('/').pop()!;
      if (init.method === 'HEAD') { st.heads++; return new Response(null, { status: stored.has(key) ? 200 : 404 }); }
      if (init.method === 'PUT') {
        st.puts++; st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight);
        await new Promise(r => setTimeout(r, putMs));
        st.inFlight--;
        if (mode === 'fail') return new Response('error code: 1101', { status: 500 });
        stored.add(key);
        return new Response('{"stored":1}', { status: 200 });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    return { st, restore: () => { globalThis.fetch = prev; } };
  }
  function mk(ready: Promise<void> = Promise.resolve()) {
    const doc = newDoc();
    doc.docId = `offload-${Math.random().toString(36).slice(2, 10)}`;
    const store = new Store(doc);
    const sess = new SyncSession(store);
    sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, writeReady: () => ready,
      blobCreds: () => ({ base: 'http://relay.test', room: 'r', tok: 'tok_0123456789', rawKey }) } as never));
    return { store, sess };
  }
  const editBurst = async (store: AnyStore, n: number, gap = 100) => {
    for (let i = 0; i < n; i++) { store.commit(() => { store.doc.title = `edit ${i} ${Math.random()}`; }); await settle(gap); }
  };

  // 1. edits keep flushing while the upload is in flight
  {
    const relay = fakeRelay('ok', 600);
    const { store, sess } = mk();
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await editBurst(store, 8);           // ~8 flushes inside the 600 ms PUT
    await settle(900);
    relay.restore();
    ok(relay.st.puts === 1, `one PUT for one asset despite 8 flushes during the upload (${relay.st.puts})`);
    ok(relay.st.maxInFlight === 1, `never two uploads of the same asset at once (max ${relay.st.maxInFlight})`);
    const ref = (store.doc as unknown as { blobs?: Record<string, { key: string }> }).blobs?.hero;
    ok(!!ref?.key, 'the reference still lands once the upload succeeds');
    sess.stop?.();
  }
  // 2. a failing upload is not re-sent by every following edit
  {
    const relay = fakeRelay('fail', 50);
    const { store, sess } = mk();
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await settle(300);
    ok(relay.st.puts === 1, `positive control: the first attempt was made (${relay.st.puts})`);
    await editBurst(store, 10, 150);     // 1.5 s of edits, inside the 5 s hold
    relay.restore();
    ok(relay.st.puts === 1, `a failed upload waits out its backoff instead of retrying per edit (${relay.st.puts} PUTs)`);
    sess.stop?.();
  }
  // 3. no upload before the socket can write (else the room token goes out and a ticket-latched room 403s)
  {
    const relay = fakeRelay('ok', 50);
    let open!: () => void;
    const { store, sess } = mk(new Promise<void>(r => { open = r; }));
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await editBurst(store, 3);
    ok(relay.st.puts === 0 && relay.st.heads === 0, `nothing is sent before writeReady (${relay.st.heads} HEAD, ${relay.st.puts} PUT)`);
    open();
    await settle(400);
    relay.restore();
    ok(relay.st.puts === 1, `the waiting pass uploads once ready (${relay.st.puts})`);
    sess.stop?.();
  }
  // Rooms with their own behaviour, for the reconnect cases: 'hang' never
  // answers a PUT unless the request is aborted, '507' is a full room.
  function roomRelay(modes: Record<string, 'ok' | 'hang' | '507'>) {
    const puts: Record<string, number> = {};
    const live = { now: 0, max: 0 };   // PUTs whose request is still open
    const prev = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
      const room = new URL(String(input)).pathname.split('/')[2];
      if (init.method === 'HEAD') return new Response(null, { status: 404 });
      if (init.method !== 'PUT') return new Response(null, { status: 404 });
      puts[room] = (puts[room] ?? 0) + 1;
      if (modes[room] === '507') return new Response('{"error":"room-blobs-full"}', { status: 507 });
      if (modes[room] === 'hang') {
        live.now++; live.max = Math.max(live.max, live.now);
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => { live.now--; reject(new DOMException('aborted', 'AbortError')); }, { once: true });
        });
      }
      return new Response('{"stored":1}', { status: 200 });
    }) as typeof fetch;
    return { puts, live, restore: () => { globalThis.fetch = prev; } };
  }
  const roomTransport = (room: string) => () => ({ kind: 'fake', send() {}, close() {}, writeReady: () => Promise.resolve(),
    blobCreds: () => ({ base: 'http://relay.test', room, tok: 'tok_0123456789', rawKey }) } as never);
  // 4. a PUT that never answers must not hold the single-flight latch for good
  {
    const relay = roomRelay({ roomA: 'hang', roomB: 'ok' });
    const doc = newDoc();
    doc.docId = `offload-hang-${Math.random().toString(36).slice(2, 10)}`;
    const store = new Store(doc);
    const sess = new SyncSession(store);
    (sess as unknown as { offloadPutTimeoutMs: number }).offloadPutTimeoutMs = 300;
    const trA = sess.addTransport(roomTransport('roomA'));
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await settle(200);
    ok(relay.puts.roomA === 1, `positive control: the upload to room A was sent and hangs (${relay.puts.roomA ?? 0})`);
    sess.removeTransport(trA);              // the reconnect: a working room B replaces A
    sess.addTransport(roomTransport('roomB'));
    await editBurst(store, 10, 100);        // 1 s of edits; A's PUT is aborted at 300 ms
    await settle(300);
    relay.restore();
    ok((relay.puts.roomB ?? 0) === 1, `after A's PUT is aborted, the asset uploads to room B (${relay.puts.roomB ?? 0} PUTs to B)`);
    ok(!!(store.doc as unknown as { blobs?: Record<string, unknown> }).blobs?.hero, 'and its reference lands');
    sess.stop?.();
  }
  // 4b. giving up on a hung PUT must END it: a timer that only stopped waiting
  //     would let the retry (after the 5 s hold) write the same key while the
  //     first request is still open, which is the concurrent write again
  {
    const relay = roomRelay({ roomA: 'hang' });
    const doc = newDoc();
    doc.docId = `offload-abort-${Math.random().toString(36).slice(2, 10)}`;
    const store = new Store(doc);
    const sess = new SyncSession(store);
    (sess as unknown as { offloadPutTimeoutMs: number }).offloadPutTimeoutMs = 300;
    sess.addTransport(roomTransport('roomA'));
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await settle(5600);                     // timeout 0.3 s + the 5 s hold
    await editBurst(store, 1, 400);         // the retry
    relay.restore();
    ok(relay.puts.roomA === 2, `positive control: the hold expired and the asset was retried (${relay.puts.roomA ?? 0} PUTs)`);
    ok(relay.live.max === 1, `the retry starts only after the hung PUT was aborted (max ${relay.live.max} open at once)`);
    sess.stop?.();
  }
  // 5. a hold earned in one room does not delay the next room
  {
    const relay = roomRelay({ roomA: '507', roomB: 'ok' });
    const doc = newDoc();
    doc.docId = `offload-room-${Math.random().toString(36).slice(2, 10)}`;
    const store = new Store(doc);
    const sess = new SyncSession(store);
    const trA = sess.addTransport(roomTransport('roomA'));
    store.commit(() => { (store.doc as unknown as { assets: Record<string, string> }).assets = { hero: big }; });
    await settle(200);
    ok(relay.puts.roomA === 1, `positive control: room A refused it as full (${relay.puts.roomA ?? 0})`);
    sess.removeTransport(trA);              // rotation: a fresh room
    sess.addTransport(roomTransport('roomB'));
    await editBurst(store, 3, 100);
    await settle(200);
    relay.restore();
    ok((relay.puts.roomB ?? 0) === 1, `the new room gets the upload at once, not after room A's 5 min hold (${relay.puts.roomB ?? 0})`);
    sess.stop?.();
  }
}

// A `blobs` reference says the bytes were uploaded once. A room that expired, a
// relay whose data was deleted, or another relay has the reference (it is in the
// document) and no picture; the copies that hold the bytes saw the reference and
// never sent them again, so everyone else had an empty element for good.
H('pictures the relay lost are put back by a copy that has them, and fetched by one that has not');
{
  const { blobKey, bytesToDataUri, encodeBlob } = await import('../kernel/src/sync/blobs.ts');
  const rawKey = new Uint8Array(32).fill(11);
  const pic = (n: number) => { const b = new Uint8Array(90 * 1024).map((_, i) => (i * n) & 0xff); return { b, uri: bytesToDataUri(b, 'image/png') }; };
  // Every session here shares one picture cache, as two tabs would, so a copy that
  // has to FETCH gets pictures no other session has touched.
  const set = async (...n: number[]) => { const p = n.map(pic); return { p, keys: await Promise.all(p.map((x) => blobKey(rawKey, x.b))) }; };
  const { p: pics, keys } = await set(3, 5, 7);
  const relay = { stored: new Map<string, Uint8Array>(), heads: 0, puts: 0, gets: 0, deny: false };
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const key = new URL(String(input)).pathname.split('/').pop()!;
    if (init.method === 'HEAD') { relay.heads++; return new Response(null, { status: relay.deny ? 403 : relay.stored.has(key) ? 200 : 404 }); }
    if (init.method === 'PUT') { relay.puts++; relay.stored.set(key, new Uint8Array(init.body as Uint8Array)); return new Response('{}'); }
    relay.gets++;
    const b = relay.stored.get(key);
    return b ? new Response(b as unknown as BodyInit) : new Response(null, { status: 404 });
  }) as typeof fetch;
  type Doc = { assets?: Record<string, string>; blobs?: Record<string, unknown>; collab?: unknown };
  /** a copy saved with all three references, holding the bytes of `has` */
  const open = (has: number[], { role, of = { p: pics, keys } }: { role?: string; of?: { p: typeof pics; keys: string[] } } = {}) => {
    const doc = newDoc();
    doc.docId = `restore-${Math.random().toString(36).slice(2, 10)}`;
    const d = doc as unknown as Doc;
    d.blobs = Object.fromEntries(of.keys.map((key, i) => [`p${i}`, { key, mime: 'image/png', size: of.p[i].b.length }]));
    d.assets = Object.fromEntries(has.map((i) => [`p${i}`, of.p[i].uri]));
    if (role) d.collab = { room: 'ws://relay.test/d/r', key: 'k', on: false, role };
    const store = new Store(doc);
    const sess = new SyncSession(store);
    sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, writeReady: () => Promise.resolve(),
      blobCreds: () => ({ base: 'http://relay.test', room: 'r', tok: 'tok_0123456789', rawKey }) } as never));
    return { store, sess, d: () => store.doc as unknown as Doc };
  };
  const count = () => { const c = [relay.heads, relay.puts]; relay.heads = relay.puts = relay.gets = 0; return c.join(' HEAD ') + ' PUT'; };

  const a = open([0, 1, 2]);
  const content = () => { const { collab: _c, ...rest } = a.d(); return JSON.stringify(rest); };
  const before = content();
  a.sess.onRelayReady(new Set());
  await settle(300);
  ok(keys.every((k) => relay.stored.has(k)), `a new room gets all three pictures (${count()})`);
  ok(content() === before, 'and the document is not changed by it');

  const theirs = await set(13, 17);
  for (const [i, k] of theirs.keys.entries()) relay.stored.set(k, await encodeBlob(rawKey, theirs.p[i].b));
  const b = open([], { of: theirs });
  b.sess.onRelayReady(new Set());
  await settle(300);
  ok(relay.gets === 2 && theirs.p.every((p, i) => b.d().assets?.[`p${i}`] === p.uri), `a copy with the references and no bytes fetches them when it joins (${relay.gets} GET)`);
  count();

  a.sess.onRelayReady(new Set());
  await settle(200);
  ok(relay.heads === 1 && relay.puts === 0, `a reconnect to a room that has them asks once (${count()})`);
  relay.stored.clear();
  a.sess.onRelayReady(new Set());
  await settle(300);
  ok(keys.every((k) => relay.stored.has(k)), `a reconnect to a room that lost them sends them all (${count()})`);

  // two people put theirs back, and the other one, who lacks the first, was here before us
  relay.stored.delete(keys[0]); relay.stored.delete(keys[1]);
  a.sess.onRelayReady(new Set(), {}, true);
  await settle(300);
  ok(keys.every((k) => relay.stored.has(k)), `a room made anew that has the last picture from someone else gets the others too (${count()})`);

  // a different picture stands under the name: the reference's own is not ours to give
  relay.stored.clear();
  const c = open([0]);
  c.d().assets!.p0 = pics[1].uri;
  c.sess.onRelayReady(new Set());
  await settle(200);
  ok(relay.puts === 0, `bytes that are not the ones a reference names are not sent (${count()})`);
  const r = open([0, 1, 2], { role: 'reader' });
  r.sess.onRelayReady(new Set());
  await settle(200);
  ok(relay.heads === 0 && relay.puts === 0, `a read-only copy sends nothing (${count()})`);

  // a refusal (a ticket from before the room was made anew) is tried again, and so is
  // a picture nobody had put back yet: by the heartbeat, with no edit from anyone
  const late = await set(19, 23);
  const has = open([0, 1], { of: late }), lacks = open([], { of: late });
  relay.deny = true;
  has.sess.onRelayReady(new Set());
  lacks.sess.onRelayReady(new Set());
  await settle(200);
  ok(relay.puts === 0 && relay.gets === 2 && !lacks.d().assets?.p0, `positive control: refused, so not sent, and the other copy asked and has nothing (${count()})`);
  relay.deny = false;
  const got = () => late.p.every((p, i) => lacks.d().assets?.[`p${i}`] === p.uri);
  for (let i = 0; i < 300 && !got(); i++) await settle(200);
  ok(got(), 'both try again by themselves, and the pictures arrive');
  for (const s of [a, b, c, r, has, lacks]) s.sess.stop?.();
  globalThis.fetch = prev;
}

// The pass over the pictures is long when there are many, and it shares the one
// upload at a time with new pictures.
H('putting pictures back: one that fails holds up no other, a busy relay is asked again from there, a new picture goes first');
{
  const { blobKey, bytesToDataUri } = await import('../kernel/src/sync/blobs.ts');
  let runs = 12; // a room each: a session that is done still has its heartbeat
  type Answer = (o: { m: string; key: string; signal?: AbortSignal | null }) => number | Promise<number> | null;
  const prev = globalThis.fetch;
  async function run(n: number, answer: (keys: string[]) => Answer, delay = 0) {
    const rawKey = new Uint8Array(32).fill(runs);
    const room = `room${runs++}`;
    const log: string[] = [];
    const stored = new Set<string>();
    const pics = Array.from({ length: n }, (_, i) => new Uint8Array(70 * 1024).map((_, j) => (j * (2 * i + 29)) & 0xff));
    const keys = await Promise.all(pics.map((p) => blobKey(rawKey, p)));
    const say = answer(keys);
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
      const [, , where, key] = new URL(String(input)).pathname.split('/'), m = init.method ?? 'GET';
      if (where !== room) return new Response(null, { status: 503 });
      log.push(`${m} ${keys.indexOf(key)}`);
      if (delay) await settle(delay);
      const s = await say({ m, key, signal: init.signal });
      if (s) return new Response(null, { status: s });
      if (m === 'PUT') { stored.add(key); return new Response('{}'); }
      return new Response(null, { status: stored.has(key) ? 200 : 404 });
    }) as typeof fetch;
    const doc = newDoc();
    doc.docId = `restore-pass-${Math.random().toString(36).slice(2, 10)}`;
    const d = doc as unknown as { assets: Record<string, string>; blobs: Record<string, unknown> };
    d.blobs = Object.fromEntries(keys.map((key, i) => [`p${i}`, { key, mime: 'image/png', size: pics[i].length }]));
    d.assets = Object.fromEntries(pics.map((p, i) => [`p${i}`, bytesToDataUri(p, 'image/png')]));
    const store = new Store(doc);
    const sess = new SyncSession(store);
    sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, writeReady: () => Promise.resolve(),
      blobCreds: () => ({ base: 'http://relay.test', room, tok: 'tok_0123456789', rawKey }) } as never));
    return { log, stored, keys, store, sess };
  }
  const poll = async (f: () => boolean, ms: number) => { for (let t = 0; t < ms && !f(); t += 50) await settle(50); return f(); };

  {
    const r = await run(5, (keys) => ({ m, key }) => m === 'PUT' && key === keys[0] ? 503 : null);
    r.sess.onRelayReady(new Set());
    await poll(() => r.stored.size === 4, 1500);
    ok(r.stored.size === 4, `the first of five cannot be stored: the other four are (${r.stored.size})`);
    ok(r.log.filter((x) => x.startsWith('HEAD')).length === 5, `and each is asked for once, not again before its upload (${r.log.filter((x) => x.startsWith('HEAD')).length} HEAD)`);
    r.sess.stop?.();
  }
  {
    const r = await run(3, (keys) => ({ m, key, signal }) => m === 'PUT' && key === keys[0]
      ? new Promise<number>((_, no) => signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')), { once: true })) : null);
    r.sess.offloadPutTimeoutMs = 200;
    r.sess.onRelayReady(new Set());
    await poll(() => r.stored.size === 2, 1500);
    ok(r.stored.size === 2, `nor does one whose upload never ends (${r.stored.size} of the other 2)`);
    r.sess.stop?.();
  }
  {
    // the fourth is refused each time, and each time the next answer is "busy"
    let busy = false;
    const r = await run(8, (keys) => ({ m, key }) => {
      if (busy) { busy = false; return 429; }
      if (m !== 'PUT' || key !== keys[3]) return null;
      busy = true;
      return 503;
    });
    r.sess.onRelayReady(new Set());
    await poll(() => r.stored.size === 7, 14_000);
    const asked = r.keys.map((_, i) => r.log.filter((x) => x === `HEAD ${i}`).length);
    ok(r.stored.size === 7 && asked.every((n, i) => i === 3 || n === (i === 4 ? 2 : 1)), `a relay that is busy half way: it goes on from there, not from the first, nor with the one that failed (${r.stored.size} of 7, HEADs ${asked.join(' ')})`);
    r.sess.stop?.();
  }
  {
    const r = await run(40, () => () => null, 40);
    r.sess.onRelayReady(new Set());
    await settle(200);
    const at = r.log.length;
    r.store.commit(() => { (r.store.doc as unknown as { assets: Record<string, string> }).assets.fresh = bytesToDataUri(new Uint8Array(80 * 1024).fill(77), 'image/png'); });
    const ref = () => !!(r.store.doc as unknown as { blobs: Record<string, unknown> }).blobs.fresh;
    await poll(ref, 5000);
    ok(ref() && r.log.length - at < 16, `a picture added meanwhile goes before the rest (after ${r.log.length - at} requests, of 80)`);
    ok(await poll(() => r.stored.size === 41, 6000), `and then the rest are put back (${r.stored.size} of 41)`);
    r.sess.stop?.();
  }
  globalThis.fetch = prev;
}

// A download that is accepted and never answered kept its picture, and every later
// try for any picture, waiting for the rest of the session.
H('a download that never ends is given up, and tried again');
{
  const { blobKey, bytesToDataUri, encodeBlob } = await import('../kernel/src/sync/blobs.ts');
  const rawKey = new Uint8Array(32).fill(91);
  const pics = [31, 37].map((n) => new Uint8Array(70 * 1024).map((_, i) => (i * n) & 0xff));
  const keys = await Promise.all(pics.map((p) => blobKey(rawKey, p)));
  const stored = new Map(await Promise.all(pics.map(async (p, i) => [keys[i], await encodeBlob(rawKey, p)] as const)));
  const prev = globalThis.fetch;
  let gets = 0;
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const key = new URL(String(input)).pathname.split('/').pop()!;
    if (!stored.has(key)) return new Response(null, { status: 404 });
    if ((init.method ?? 'GET') === 'GET' && !gets++) return new Promise<Response>((_, no) => init.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')), { once: true }));
    return new Response(stored.get(key) as unknown as BodyInit);
  }) as typeof fetch;
  const doc = newDoc();
  doc.docId = `held-${Math.random().toString(36).slice(2, 10)}`;
  const d = doc as unknown as { assets?: Record<string, string>; blobs?: Record<string, unknown> };
  d.blobs = Object.fromEntries(keys.map((key, i) => [`p${i}`, { key, mime: 'image/png', size: pics[i].length }]));
  const store = new Store(doc);
  const sess = new SyncSession(store);
  sess.offloadPutTimeoutMs = 300;
  sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, writeReady: () => Promise.resolve(),
    blobCreds: () => ({ base: 'http://relay.test', room: 'held', tok: 'tok_0123456789', rawKey }) } as never));
  sess.onRelayReady(new Set());
  const got = () => pics.filter((p, i) => (store.doc as unknown as typeof d).assets?.[`p${i}`] === bytesToDataUri(p, 'image/png')).length;
  await settle(150);
  ok(gets === 1 && got() === 0, `positive control: the first download is held open (${gets} GET)`);
  for (let i = 0; i < 100 && got() < 2; i++) await settle(200);
  ok(got() === 2, `both pictures arrive, with no reconnect and no edit (${got()} of 2, ${gets} GET)`);
  sess.stop?.();
  globalThis.fetch = prev;
}

// An upload that failed waited for the next edit. When the edit that places the
// picture fits a nearly full server and the picture does not, nobody else would
// ever ask for it.
H('a picture whose upload failed is sent later without an edit; one that can never fit is not');
{
  const prev = globalThis.fetch;
  const run = async (status: number, id: string) => {
    let puts = 0, refuse = true;
    globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
      if (!String(input).includes(`/b/${id}/`)) return new Response(null, { status: 404 });
      if (init.method !== 'PUT') return new Response(null, { status: 404 });
      puts++;
      return new Response('{}', { status: refuse ? status : 200 });
    }) as typeof fetch;
    const doc = newDoc();
    doc.docId = id;
    const store = new Store(doc);
    const sess = new SyncSession(store);
    sess.addTransport(() => ({ kind: 'fake', send() {}, close() {}, writeReady: () => Promise.resolve(),
      blobCreds: () => ({ base: 'http://relay.test', room: id, tok: 'tok_0123456789', rawKey: new Uint8Array(32).fill(5) }) } as never));
    const uri = 'data:image/png;base64,' + Buffer.alloc(80 * 1024, 66).toString('base64');
    const d = () => store.doc as unknown as { assets?: Record<string, string>; blobs?: Record<string, unknown> };
    store.commit(() => { (d().assets ??= {}).pic = uri; });
    await settle(400);
    const first = puts;
    refuse = false;
    for (let i = 0; i < 65 && !d().blobs?.pic; i++) await settle(200);
    sess.stop?.();
    return { first, puts, there: !!d().blobs?.pic };
  };
  const full = await run(503, 'later-503');
  ok(full.first === 1 && full.there && full.puts === 2, `refused for want of space: sent again by itself (${full.puts} PUT)`);
  const never = await run(507, 'later-507');
  ok(never.first === 1 && !never.there && never.puts === 1, `the room's own limit: not asked again (${never.puts} PUT)`);
  globalThis.fetch = prev;
}

// A room made anew under the same name numbers its log from 1 again. A reconnect
// that asks for "everything after 20" then misses what stands there as 1 to 20.
H('a reconnect notices that the room was made anew');
{
  const { Bookmark } = await import('../kernel/src/sync/bookmark.ts');
  /** the relay's replay (server/sync-worker), as far as numbers go */
  const room = (name: string, seq: number, snap = 0) => ({ name, seq, snap });
  const replay = (b: InstanceType<typeof Bookmark>, r: ReturnType<typeof room>) => {
    const since = b.since();
    let from = since;
    const got: number[] = [];
    if (r.snap && (since === 0 || r.snap >= since)) { b.saw(r.snap, `${r.name}-snap${r.snap}`); from = r.snap; for (let q = 1; q <= from; q++) got.push(q); }
    for (let q = from + 1; q <= r.seq; q++) { b.saw(q, `${r.name}${q}`, true); got.push(q); }
    return { same: b.ready(r.seq), got };
  };
  const wrong: string[] = [];
  for (const oldRoom of [room('a', 20), room('a', 1), room('a', 20, 20), room('a', 20, 15)]) {
    for (let seq = 0; seq <= 45; seq++) for (let snap = 0; snap <= seq; snap += 5) {
      const b = new Bookmark();
      replay(b, oldRoom);
      const first = replay(b, room('b', seq, snap));
      const got = first.same ? first.got : replay(b, room('b', seq, snap)).got;
      if (got.length !== seq) wrong.push(`${oldRoom.seq}/${oldRoom.snap} then ${seq}/${snap}`);
    }
  }
  ok(!wrong.length, `whatever the new room holds, all of it arrives, with one more connection at most ${wrong.slice(0, 4).join(', ')}`);
  const again: string[] = [];
  for (let seq = 1; seq <= 45; seq++) for (let snap = 0; snap <= seq; snap += 5) for (let more = 0; more < 4; more++) for (const newer of [snap, seq]) {
    const b = new Bookmark();
    replay(b, room('a', seq, snap));
    if (!replay(b, room('a', seq + more, newer)).same) again.push(`${seq}/${snap} +${more} ${newer}`);
    // its own edit, known by the ack
    b.saw(seq + more + 1, `a${seq + more + 1}`);
    const r = replay(b, room('a', seq + more + 1, newer));
    if (!r.same || r.got.length > 1 && newer < seq + more) again.push(`ack ${seq}`);
  }
  ok(!again.length, `the same room is never taken for a new one, and one known frame is all it sends again ${again.slice(0, 4).join(', ')}`);
}

// A relay deletes every edit up to the number a snapshot is stored under.
H('the number for a snapshot counts only frames that are here, with none missing');
{
  const { Bookmark } = await import('../kernel/src/sync/bookmark.ts');
  const b = new Bookmark();
  b.saw(1, 'a1', true); b.saw(2, 'a2', true);
  b.saw(4, 'a4', true); // 3 could not be read here
  ok(b.at() === 2 && b.since() === 1, `one left out: it stops there, and the next connection asks for it (${b.at()})`);
  b.ready(9);
  ok(b.at() === 2, `the room's own count does not move it (${b.at()})`);
  b.saw(7, 'snap7');
  ok(b.at() === 7, `a snapshot holds all before it (${b.at()})`);
  b.check(7, 'other');
  b.saw(7, 'a7', true); b.saw(8, 'a8', true);
  ok(b.at() === -1, `in a room made anew there is none until all of it was read (${b.at()})`);
}

// The shared doc-fields lists (kernel/src/docfields.ts) that every app imports:
// identity kept live on restore, and the capability/secret projections — proven
// here so the one module the apps depend on has the behaviour pinned centrally.
H('docfields: identity is taken from the live doc on restore, never the snapshot');
{
  const live = { docId: 'new', collab: { on: false }, readonly: true, title: 'live' } as Record<string, unknown>;
  const restored = { docId: 'old', collab: { on: true }, template: true, title: 'snap' } as Record<string, unknown>;
  keepLiveIdentity(restored, live);
  ok(restored.docId === 'new', 'docId comes from live');
  ok((restored.collab as { on: boolean }).on === false, 'collab comes from live (sharing stays off)');
  ok(restored.readonly === true, 'readonly comes from live');
  ok(!('template' in restored), 'a field live lacks is DELETED from the restored doc (no snapshot leak)');
  ok(restored.title === 'snap', 'non-identity content is left as the snapshot had it');
  ok([...FROM_LIVE].join() === 'docId,collab,readonly,template', 'FROM_LIVE is the agreed superset');
}

H('docfields: withoutCaps drops top-level capabilities, keeps content');
{
  const doc = { docId: 'x', slides: [], title: 't', collab: { ownerPriv: 'SECRET' } } as Record<string, unknown>;
  const stripped = withoutCaps(doc) as Record<string, unknown>;
  ok(!('collab' in stripped), 'withoutCaps removes collab');
  ok(stripped.docId === 'x' && 'slides' in stripped && stripped.title === 't', 'content is kept');
  ok((doc as { collab?: unknown }).collab !== undefined, 'the source doc is untouched (shallow copy)');
  ok([...CAP_FIELDS].join() === 'collab', 'CAP_FIELDS is the top-level capability denylist');
}

H('docfields: collabForReader is an allowlist — unknown + known secrets fail closed');
{
  const dirty = {
    room: 'r', key: 'k', owner: 'o', writerPub: 'wp', on: true, v: 2, role: 'writer',
    ownerPriv: 'X', writerPriv: 'Y', invite: { priv: 'Z' }, audience: {}, sync: { v: SYNC_V },
    links: [{ url: 'https://leak' }], futureSecret: 'LEAK',
  } as Record<string, unknown>;
  const clean = collabForReader(dirty);
  ok(!('ownerPriv' in clean) && !('writerPriv' in clean) && !('invite' in clean) && !('audience' in clean),
    'the write/owner secrets are dropped');
  ok(!('sync' in clean), 'the CRDT sync stamp is dropped (readers carry no stamp)');
  ok(!('links' in clean) && !('futureSecret' in clean), 'link records and any UNKNOWN field are dropped — the allowlist fails closed');
  ok(clean.role === 'reader', 'role is FORCED to reader — a writer source never projects as a writer (#588 class)');
  ok(Object.keys(clean).sort().join() === 'key,on,owner,role,room,v,writerPub', 'exactly the allowlisted fields + the forced role survive');
  ok(clean.room === 'r' && clean.key === 'k', 'room + the symmetric read key are kept (a reader must decrypt + join)');
  ok([...COLLAB_READER_KEEP].length === 6, 'COLLAB_READER_KEEP is the 6-field public allowlist (role is forced, not copied)');
}

H('docfields: collabForInvite keeps sync, attaches a FRESH invite, role from it');
{
  const dirty = {
    room: 'r', key: 'k', owner: 'o', writerPub: 'wp', on: true, v: 2, role: 'writer',
    sync: { v: SYNC_V }, invite: { pub: 'SOURCE', priv: 'sourceSecret', role: 'writer', sig: 's' },
    ownerPriv: 'X', writerPriv: 'Y', audience: {},
    links: [{ url: 'https://leak' }], ownerSecret: 'LEAK',
  } as Record<string, unknown>;
  const fresh = { pub: 'FRESH', priv: 'freshSecret', role: 'commenter', sig: 'f' };
  const inv = collabForInvite(dirty, fresh);
  ok('sync' in inv, 'an invite copy keeps sync (it contributes, so it forks from the stamp)');
  ok(inv.invite === fresh, 'the invite is the FRESH one passed in');
  ok((inv.invite as { pub: string }).pub === 'FRESH', 'never the source invite — that delegation can’t ride along');
  ok(inv.role === 'commenter', 'the top-level role is taken FROM the fresh invite (a commenter invite opens locked)');
  ok(!('ownerPriv' in inv) && !('writerPriv' in inv) && !('audience' in inv), 'owner/writer secrets are dropped');
  ok(!('links' in inv) && !('ownerSecret' in inv), 'an invite copy carries NO unknown field (links / ownerSecret dropped)');
  ok([...COLLAB_INVITE_KEEP].slice(-1)[0] === 'sync' && ![...COLLAB_INVITE_KEEP].includes('invite' as never), 'COLLAB_INVITE_KEEP is the reader list plus sync (invite comes from the param, not the allowlist)');
}

H('docfields: a reader copy with NO sync stamp joins a live room and converges');
{
  const docId = `ro-conv-${Math.random().toString(36).slice(2, 10)}`;
  // W: the live room — a writer with secrets + (conceptually) a sync stamp.
  const wdoc = newDoc(); wdoc.docId = docId;
  (wdoc as unknown as { collab: Record<string, unknown> }).collab = {
    room: 'r', key: 'k', on: true, v: 2, owner: 'o', ownerPriv: 'SECRET',
    writerPub: 'wp', writerPriv: 'WSECRET', role: 'writer', invite: { priv: 'INV' }, sync: { v: SYNC_V },
  };
  const W = new Store(JSON.parse(JSON.stringify(wdoc)));
  const sW = new SyncSession(W);
  W.commit(() => { W.doc.title = 'room content'; });
  await settle();
  // The reader copy carries only collabForReader(W.collab): no sync, no secrets.
  const rcollab = collabForReader((W.doc as unknown as { collab: Record<string, unknown> }).collab);
  ok(!('sync' in rcollab) && !('writerPriv' in rcollab) && !('ownerPriv' in rcollab),
    'the reader copy is built with no sync stamp and no write/owner secrets');
  const rdoc = newDoc(); rdoc.docId = docId; rdoc.title = 'stale';
  (rdoc as unknown as { collab: Record<string, unknown> }).collab = rcollab;
  const R = new Store(JSON.parse(JSON.stringify(rdoc)));
  const sR = new SyncSession(R);
  await settle();
  ok(R.doc.title === 'room content',
    `the no-stamp reader converged to the room content (got ${JSON.stringify(R.doc.title)})`);
  sW.stop?.(); sR.stop?.();
}

H('docfields: a key rotation carries sync + links onto fresh keys, drops the rest');
{
  const fresh = { room: 'NEW', key: 'NK', on: true, v: 2, owner: 'o2', ownerPriv: 'FRESHPRIV', role: 'writer' } as Record<string, unknown>;
  const old = {
    room: 'OLD', key: 'OK', on: true, v: 2, owner: 'o1', ownerPriv: 'OLDPRIV',
    sync: { v: SYNC_V, tag: 'history' }, links: [{ url: 'https://pub/1' }], writerPriv: 'W',
  } as Record<string, unknown>;
  const rot = carryThroughRotation(fresh, old) as Record<string, unknown>;
  ok(rot.room === 'NEW' && rot.key === 'NK' && rot.ownerPriv === 'FRESHPRIV', 'the fresh keys win — the rotation revokes the old ones');
  ok(JSON.stringify(rot.sync) === JSON.stringify(old.sync), 'the CRDT sync stamp is carried over (history survives)');
  ok(JSON.stringify(rot.links) === JSON.stringify(old.links), 'published links survive the reset (maintainer ruling)');
  ok(!('writerPriv' in rot), 'an old private half is NOT carried — it is revoked');
  ok([...COLLAB_ROTATE_KEEP].join() === 'sync,links', 'COLLAB_ROTATE_KEEP is sync + links');
  ok(carryThroughRotation(fresh, undefined) === fresh, 'no old block → the fresh collab is returned as-is');
}

H('rotateKeys rebuilds with fresh keys but preserves sync + links (kernel + dash share the helper)');
{
  const { rotateKeys } = await import('../kernel/src/sync/online.ts');
  const doc = newDoc(); doc.docId = `rot-${Math.random().toString(36).slice(2, 10)}`;
  (doc as unknown as { collab: Record<string, unknown> }).collab = {
    room: 'old-room', key: 'old-key', on: true, v: 2, owner: 'o', ownerPriv: 'OLD',
    sync: { v: SYNC_V, tag: 'keepme' }, links: [{ url: 'https://pub/x' }],
  };
  const store = new Store(JSON.parse(JSON.stringify(doc)));
  const sess = new SyncSession(store);
  await (rotateKeys as (s: unknown, st: unknown) => Promise<void>)(sess, store);
  const c = (store.doc as unknown as { collab: Record<string, unknown> }).collab;
  ok(c.room !== 'old-room' && c.key !== 'old-key', 'rotateKeys minted fresh room + key (access reset)');
  ok((c.sync as { tag?: string })?.tag === 'keepme', 'the sync stamp survived the rotation');
  ok(JSON.stringify(c.links) === JSON.stringify([{ url: 'https://pub/x' }]), 'the published links survived the rotation');
  ok(c.ownerPriv !== 'OLD', 'the old owner private key is gone (revoked)');
  sess.stop?.();
}

// Undo/redo move CONTENT, never identity. Two halves: stopSharing is no longer
// its own undo step (kernel markShared), AND the Store keeps the live identity
// set (docId, collab, readonly — restoregate's FROM_LIVE) across a restore, so a
// prior edit's snapshot can't resurrect an old docId, a stale sharing flag or a
// dropped read-only mode.
H('undo/redo keep the live identity (docId, collab, readonly), never the snapshot');
type Id = { collab: { on: boolean }; docId: string; readonly?: boolean; title: string };
const freshShared = () => {
  const doc = newDoc(); doc.docId = 'live-id';
  (doc as unknown as { collab: { room: string; key: string; on: boolean } }).collab = { room: 'r', key: 'k', on: true };
  const store = new Store(JSON.parse(JSON.stringify(doc)));
  return { store, sess: new SyncSession(store) };
};
// Both halves must prove the fix — i.e. the restored snapshot must carry STALE
// identity, so the row goes RED on main's unfixed store. The identity-changing
// actions (Stop sharing via markShared, "Duplicate as new deck", a present-only
// save) therefore run AFTER the step whose snapshot the undo/redo pops.
{
  // UNDO: edit, THEN change identity, THEN undo — the content-edit snapshot it
  // pops was taken while sharing was on / docId was live-id / no readonly.
  const { stopSharing } = await import('../kernel/src/sync/online.ts');
  const { store, sess } = freshShared();
  store.commit(() => { store.doc.title = 'a real edit'; });
  stopSharing(sess as never, store as never);
  const d0 = store.doc as unknown as { docId: string; readonly?: boolean };
  d0.docId = 'new-id'; d0.readonly = true; store.setDirty(true);
  store.undo(); // pops the content-edit snapshot (stale identity on main)
  const d = store.doc as unknown as Id;
  ok(d.collab.on === false, 'undo keeps the live collab (sharing stays off)');
  ok(d.docId === 'new-id', 'undo keeps the live docId, not the snapshot’s old one');
  ok(d.readonly === true, 'undo keeps the live read-only mode');
  ok(d.title !== 'a real edit', 'undo still reverted the genuine content edit');
  sess.stop?.();
}
{
  // REDO: edit, undo, THEN change identity, THEN redo. The redo entry was
  // captured at undo time — before the identity changes — so it carries the
  // OLD identity, and main resurrects all three on redo (slides' sequence).
  const { stopSharing } = await import('../kernel/src/sync/online.ts');
  const { store, sess } = freshShared();
  store.commit(() => { store.doc.title = 'a real edit'; });
  store.undo(); // redo entry captured here still has the OLD identity
  stopSharing(sess as never, store as never);
  const d0 = store.doc as unknown as { docId: string; readonly?: boolean };
  d0.docId = 'new-id'; d0.readonly = true; store.setDirty(true);
  store.redo(); // pops the stale-identity redo entry
  const r = store.doc as unknown as Id;
  ok(r.collab.on === false, 'redo keeps the live collab (sharing stays off)');
  ok(r.docId === 'new-id', 'redo keeps the live docId, not the snapshot’s old one');
  ok(r.readonly === true, 'redo keeps the live read-only mode');
  ok(r.title === 'a real edit', 'redo re-applied the content edit');
  sess.stop?.();
}

// A deck's FIRST save must carry its CRDT state, even though a never-saved deck
// isn't share-eligible yet (enableSharing runs after the stamp). Without it, a
// colleague's offline edit on that file is LOST to the author's older edits:
// test-sync.ts measures the engine side; this pins that stampInto writes it.
H("a never-shared deck's FIRST save carries its sync state");
{
  const doc = newDoc(); doc.docId = `first-${Math.random().toString(36).slice(2, 8)}`;
  delete (doc as { collab?: unknown }).collab // as a brand-new deck arrives: no credentials yet
  const st = new Store(doc);
  const ss = new SyncSession(st);
  await settle(); // credentials are minted asynchronously at creation
  ok(!!(st.doc as { collab?: unknown }).collab, 'setup: the session minted credentials for the new deck')
  ok(!(ss as unknown as { shareEligible: () => boolean }).shareEligible(), 'setup: not yet share-eligible (never saved, never shared): the case under test')
  st.commit(() => { st.doc.title = 'first draft'; });
  await settle();
  const saved = JSON.parse(JSON.stringify(st.doc));
  (ss as unknown as { stampInto: (d: unknown) => void }).stampInto(saved);
  ss.stop?.();
  ok(saved.collab?.sync?.v === SYNC_V, 'the first save is stamped with the CRDT state (collab.sync, current SYNC_V)')
}


H('large-deck ordinary flush does not serialize or decode unchanged asset bytes');
{
  // Real sessions, but no relay. 135 MB of embedded data URI strings in a
  // 1,487-slide deck; only the metadata changes across ordinary edits.
  const doc = newDoc();
  doc.docId = 'large-shadow-' + Math.random().toString(36).slice(2);
  doc.slides = Array.from({ length: 1487 }, (_, i) => ({ ...emptySlide(), id: 's' + i }));
  doc.assets = Object.fromEntries(Array.from({ length: 135 }, (_, i) => [
    'asset-' + i, 'data:image/png;base64,' + 'A'.repeat(999_976) + String(i).padStart(4, '0'),
  ]));
  const st = new Store(doc);
  const ss = new SyncSession(st);
  // Warm the asset-info cache; the real initial validation is still required.
  ss.flush();
  await settle();
  const originalStringify = JSON.stringify;
  const originalAtob = globalThis.atob;
  let serializedAssetBytes = 0, decodedBytes = 0;
  let calls = 0;
  const measure = (value: unknown) => {
    if (typeof value === 'string' && value.startsWith('data:')) serializedAssetBytes += value.length;
  };
  // Observe top-level asset serialization and full-deck serialization without
  // changing the native result or adding a replacer to the hot path.
  JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
    calls++;
    measure(value);
    if (value && typeof value === 'object' && 'assets' in value) {
      for (const item of Object.values((value as { assets?: Record<string, string> }).assets ?? {})) measure(item);
    }
    return Reflect.apply(originalStringify, JSON, [value, ...rest]);
  }) as typeof JSON.stringify;
  // Count only the fixture's media payloads, not short key/proof base64
  // decoded by unrelated asynchronous presence and credential minting.
  let replacementDecodes = 0;
  globalThis.atob = (value: string) => {
    if (value.length >= 999_980) decodedBytes += value.length;
    if (value.length === 1_000_000 && value.startsWith('BBBB')) replacementDecodes++;
    return originalAtob(value);
  };
  const start = performance.now();
  try {
    for (let i = 0; i < 8; i++) {
      st.doc.slides[0].notes = 'edit ' + i;
      ss.flush();
      await Promise.resolve();
      await Promise.resolve();
    }
    const elapsed = performance.now() - start;
    ok(serializedAssetBytes === 0, 'eight warmed flushes serialize zero unchanged embedded asset bytes');
    ok(decodedBytes === 0, 'eight warmed flushes decode zero unchanged embedded asset bytes');
    ok(st.doc.assets && Object.keys(st.doc.assets).length === 135, 'all original assets remain in the live deck');
    console.log('  measured: eight flushes, ' + calls + ' JSON.stringify calls, ' +
      serializedAssetBytes + ' asset characters serialized, ' + decodedBytes + ' base64 characters decoded, ' + elapsed.toFixed(1) + ' ms');
    const old = st.doc.assets!['asset-0'];
    st.doc.assets!['asset-0'] = 'data:image/png;base64,' + 'B'.repeat(1_000_000);
    ss.flush();
    await settle();
    ok(decodedBytes === 1_000_000 && replacementDecodes === 1, `replacement validates only its new bytes once (media characters ${decodedBytes}, replacement decodes ${replacementDecodes})`);
    ok(st.doc.assets!['asset-0'] !== old, 'replacement remains in the live asset map');
    const shadow = (ss as unknown as { shadow: typeof doc }).shadow;
    ok(shadow.assets !== st.doc.assets && shadow.slides !== st.doc.slides, 'shadow containers are detached');
    ok(shadow.assets?.['asset-0'] === st.doc.assets!['asset-0'], 'shadow shares immutable asset value');
    ok(!('collab' in shadow), 'shadow excludes private collaboration state');
    delete st.doc.assets!['asset-0'];
    ss.flush();
    await settle();
    ok(!('asset-0' in ((ss as unknown as { shadow: typeof doc }).shadow.assets ?? {})), 'deletion drops the shadow asset reference');
    const cache = (ss as unknown as { assetInfo: Map<string, unknown> }).assetInfo;
    ok(!cache.has('asset-0'), 'deletion drops cached validation metadata and its asset reference');
  } finally {
    JSON.stringify = originalStringify;
    globalThis.atob = originalAtob;
    ss.stop?.();
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
// BroadcastChannel and the heartbeat keep node's event loop alive
process.exit(failures ? 1 : 0);
