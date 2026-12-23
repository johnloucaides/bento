#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// No acknowledged edit is ever lost, whatever people and their connections do.
//
//   node scripts/test-sync-acked.ts            SEEDS=6 rooms of each kind
//   SEED=7 node scripts/test-sync-acked.ts     one seed again
//
// A relay deletes every edit up to the number a snapshot is stored under. So a
// copy that stores one without having applied all of those deletes other people's
// work, and nobody is told. This happened when a reconnect's `ready` overtook the
// edits before it, which were still being decrypted.
//
// The REAL clients (slides on the kernel transport, dash on its own; store,
// session and transport) and the REAL relay (server/sync-worker), in one process,
// with a connection between them that is slow, is cut at any point in either
// direction, and a relay that refuses edits and snapshots for a while, and in every
// other room also frames of more than a few edits as too large. Decryption
// takes a random time. People open old copies and saved ones, edit, save, open
// again, and leave. Each edit has a place of its own, so whether it is there is
// never a matter of who wrote last. In signed rooms (`w`) and older ones (`r`).
//
//   [only in a snapshot] an edit the relay refused, but which is in its author's
//                       snapshot, is sent again, and outlives the next snapshot
//   at every snapshot   it holds each edit stored up to its number
//   at the end          a fresh copy of the first file shows every edit that was
//                       acknowledged, and those are all that the people still there made
//   [made anew]         the same, where the relay also loses its data, all of it or back
//                       to an earlier copy: a fresh copy of the first file shows every
//                       edit that anyone still there has, whoever made it
//
// The seed fixes what people do and every delay. The machine's own timing is not
// fixed, so a seed that failed may need a few runs to fail again.

(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = class { onmessage = null; postMessage() {} close() {} };
(globalThis as { window?: unknown }).window = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (h: number) => clearTimeout(h),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms), clearInterval: (h: number) => clearInterval(h),
  addEventListener: () => {},
};
(globalThis as { document?: unknown }).document = { hidden: false, addEventListener() {} };
console.warn = () => {}; // refusals are said out loud; here they are the point

const { register } = await import('node:module');
register('./lib/ts-resolve-hooks.mjs', import.meta.url);

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const { Room, mkState, lastServer, req, ok, finish } = await import('./lib/relay-harness.ts');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await sleep(5); return fn(); };
function mulberry(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Clients decrypt slowly. The rig's own reading goes through `open`, which does not.
let slow = () => 0;
const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
crypto.subtle.decrypt = (async (...a: Parameters<typeof decrypt>) => { const ms = slow(); if (ms) await sleep(ms); return decrypt(...a); }) as typeof decrypt;
const dec = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));

// --- one room and the ways to it ---------------------------------------------------
let net: Relay | null = null;
class Relay {
  state = mkState();
  room = new Room(this.state as Any, {} as Any);
  /** one message at a time, as a Durable Object */
  queue: Promise<unknown> = Promise.resolve();
  links = new Set<Link>();
  /** the relay's own refusal for a frame it could not store */
  full = 0;
  /** it stores snapshots and no edits */
  editsFull = false;
  /** a frame of more edits than this is refused as too large */
  most = Infinity;
  key!: CryptoKey;
  /** `actor:seq` → the first number it was stored under */
  stored = new Map<string, number>();
  edits: Edit[] = [];
  /** came in a saved copy, and that was acknowledged */
  kept = new Set<Edit>();
  bad: string[] = [];
  snaps = 0;
  rnd: () => number;
  read: (d: Any, slot: number) => Any;
  constructor(rnd: () => number, read: (d: Any, slot: number) => Any) { this.rnd = rnd; this.read = read; }
  run<T>(fn: () => Promise<T>): Promise<T> { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }
  async open(f: { i: string; d: string }): Promise<Any> {
    return JSON.parse(new TextDecoder().decode(await decrypt({ name: 'AES-GCM', iv: dec(f.i) }, this.key, dec(f.d))));
  }
  async message(server: Any, text: string) {
    if (text === 'ping') return;
    const f = JSON.parse(text);
    if ((f.p === 1 && this.editsFull) || ((f.p === 1 || f.snap === 1) && this.rnd() < this.full)) return server.send(JSON.stringify({ ctl: 'refused', code: 'storage-failed', bytes: f.d.length, k: f.k }));
    if (f.p === 1 && this.most < Infinity) {
      const frame = await this.open(f);
      if (frame.t === 'ops' && frame.ops.length > this.most) return server.send(JSON.stringify({ ctl: 'refused', code: 'too-large', max: 1, got: text.length, k: f.k }));
    }
    const before = this.state.store.get('snap');
    const seq = this.state.store.get('seq') ?? 0;
    await this.room.onMessage(server, text);
    if (f.p === 1 && this.state.store.get('seq') !== seq) {
      const frame = await this.open(f);
      // what a saved copy brought along, whole: every edit it knows is stored with it
      const all = frame.t === 'snap' ? this.edits.filter((e) => this.read(frame.doc, e.slot) === e.v).flatMap((e) => e.ops).map((o) => ({ a: o.split(':')[0], s: +o.split(':')[1] })) : frame.ops;
      for (const o of all) if (!this.stored.has(`${o.a}:${o.s}`)) this.stored.set(`${o.a}:${o.s}`, (seq as number) + 1);
    }
    const snap = this.state.store.get('snap') as Any;
    if (snap !== before) {
      this.snaps++;
      const { doc, state } = await this.open(snap);
      // in the document, or beside it, waiting for an earlier edit the relay never got
      const wait = new Set((state.wait ?? []).map((o: Any) => `${o.a}:${o.s}`));
      for (const e of this.edits) if (e.ops.length && !e.ops.some((o) => wait.has(o)) && e.ops.every((o) => (this.stored.get(o) ?? Infinity) <= snap.q) && this.read(doc, e.slot) !== e.v) this.bad.push(`edit ${e.v}, stored as ${this.stored.get(e.ops[0])}, is not in the snapshot for ${snap.q}`);
    }
  }
}
/** The relay loses its data and has what `copy` of it holds: nothing, or an older state. */
async function anew(relay: Relay, copy?: { store: [string, unknown][]; stored: [string, number][] }) {
  await relay.run(async () => {
    relay.state = mkState();
    for (const [k, v] of copy?.store ?? []) relay.state.store.set(k, v);
    relay.room = new Room(relay.state as Any, {} as Any);
    relay.stored = new Map(copy?.stored);
    relay.kept.clear();
  });
  for (const l of [...relay.links]) l.cut();
}
type Edit = { slot: number; v: string; ops: string[] };

/** The WebSocket the clients open: each way in order, a little late, and what is on
 *  the way when it is cut is gone. */
class Link {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  readyState = 0;
  onopen: Any = null; onmessage: Any = null; onclose: Any = null; onerror: Any = null;
  relay = net!;
  server: Any = null;
  up: Promise<void> = Promise.resolve();
  down: Promise<void> = Promise.resolve();
  constructor(url: string) {
    const u = new URL(url);
    this.relay.links.add(this);
    void this.relay.run(async () => {
      if (this.readyState) return;
      const res = await this.relay.room.fetch(req(`https://relay${u.pathname}${u.search}`, { upgrade: 'websocket' }) as Any);
      if (res.status !== 101) return void this.cut();
      const s = this.server = lastServer();
      const early = s.sent.splice(0);
      s.send = (t: string) => { this.down = this.down.then(async () => { await this.late(); if (this.readyState === 1) this.onmessage?.({ data: t }); }); };
      s.close = () => { s.closed = true; void this.down.then(() => this.cut()); };
      if (this.readyState) { s.closed = true; return; }
      this.down = this.late().then(() => { if (this.readyState) return; this.readyState = 1; this.onopen?.({}); });
      for (const t of early) s.send(t);
    });
  }
  late() { return this.relay.rnd() < 0.5 ? Promise.resolve() : sleep(this.relay.rnd() * 4); }
  addEventListener() {}
  removeEventListener() {}
  send(text: string) {
    this.up = this.up.then(async () => {
      await this.late();
      if (this.readyState !== 1) return;
      await this.relay.run(async () => { if (!this.server.closed) await this.relay.message(this.server, text); });
    });
  }
  close() { this.cut(); }
  cut() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.server) this.server.closed = true;
    this.relay.links.delete(this);
    setTimeout(() => this.onclose?.({ code: 1006 }), 0);
  }
}
(globalThis as Any).WebSocket = Link;

// --- the apps ----------------------------------------------------------------------
const SLOTS = 400;
const slides = { ...(await import('../slides/src/store.ts')) as Any, ...(await import('../slides/src/sync/session.ts')) as Any };
const dash = { ...(await import('../dash/src/store.ts')) as Any, ...(await import('../dash/src/sync/session.ts')) as Any };
const APPS: Record<string, Any> = {
  slides: {
    ...slides, online: '../kernel/src/sync/online.ts',
    base: () => ({ format: 'bento/slides', version: 1, docId: 'acked', title: 'Deck', aspect: '16:9', slides: [{ id: 's1', notes: '', transition: 'fade', elements: Array.from({ length: SLOTS }, (_, i) => ({ id: `e${i}`, type: 'text', x: 0, y: 0, w: 60, h: 10, html: '-' })) }] }),
    // half are text in a box that is there, half a new box
    edit: (store: Any, slot: number, v: string) => store.commit(() => {
      const els = store.doc.slides[0].elements;
      if (slot % 2) els.find((e: Any) => e.id === `e${slot}`).html = v;
      else els.push({ id: `n${slot}`, type: 'text', x: 0, y: 0, w: 60, h: 10, html: v });
    }),
    read: (d: Any, slot: number) => d.slides[0].elements.find((e: Any) => e.id === (slot % 2 ? `e${slot}` : `n${slot}`))?.html,
  },
  dash: {
    ...dash, online: '../dash/src/sync/online.ts',
    base: () => ({ format: 'bento/dash', version: 1, policy: 'bento-dash-1', docId: 'acked', title: 'Book', sheets: [{ id: 'sh', kind: 'table', name: 'Data', rids: [[1, SLOTS]], nextRid: SLOTS + 1, columns: [{ id: 't', name: 'Text', type: 'text' }], data: { t: { enc: 'raw', v: Array(SLOTS).fill('-') } }, steps: [] }] }),
    edit: (store: Any, slot: number, v: string) => store.commit([{ op: 'setCells', sheet: 'sh', col: 't', rids: [slot + 1], v: [v] }]),
    read: (d: Any, slot: number) => { const c = d.sheets[0].data.t; return c.enc === 'dict' ? c.dict[c.v[slot]] : c.v[slot]; },
  },
};
// The transports keep one connection per page in a module variable: a page each.
const pages: Record<string, Any[]> = { slides: [], dash: [] };
let made = 0;
type Person = { store: Any; session: Any; page: Any; tr: Any; edits: Edit[]; brought: Edit[] };
async function join(app: string, doc: Any): Promise<Person> {
  const page = pages[app].pop() ?? await import(`${APPS[app].online}?page=${++made}.ts`) /* a name the loader hook takes */;
  Object.assign(page.OnlineTransport, { EDIT_GAP_MS: 1 });
  const store = new APPS[app].Store(doc);
  const session = new APPS[app].SyncSession(store);
  page.joinFromDoc(session, store);
  // what the file brings along: acknowledged as a whole
  const brought = net!.edits.filter((e) => APPS[app].read(doc, e.slot) === e.v);
  return { store, session, page, tr: page.onlineTransport(), edits: [], brought };
}
function leave(app: string, p: Person) { if (!p.session.forkOwed) for (const e of p.brought) net!.kept.add(e); clearInterval(p.session.heartbeat); p.session.flush?.(); p.page.disconnectOnline(p.session); pages[app].push(p.page); }
const saved = (p: Person) => { const d = JSON.parse(JSON.stringify(p.store.doc)); p.session.stampInto(d); return d; };

// --- one room's story ---------------------------------------------------------------
async function story(app: string, kind: 'w' | 'r', seed: number, loses: boolean) {
  const A = APPS[app], rnd = mulberry(seed), pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
  const relay = net = new Relay(mulberry(seed ^ 0x5bd1e995), A.read);
  const delay = mulberry(seed ^ 0x1b873593);
  if (seed % 2) relay.most = 3;
  let backup: Parameters<typeof anew>[1];
  slow = () => delay() < 0.4 ? 0 : delay() * 12;
  const mint = await import('../kernel/src/sync/online.ts');
  let collab: Any = await mint.mintCollab();
  collab.room = collab.room.replace(/^wss?:\/\/[^/]+\/d\/w/, `ws://relay.test/d/${kind}`);
  if (kind === 'r') collab = { room: collab.room, key: collab.key, on: true };
  relay.key = await crypto.subtle.importKey('raw', dec(collab.key), 'AES-GCM', false, ['decrypt']);
  const base = { ...A.base(), collab };
  const copy = () => JSON.parse(JSON.stringify(base));
  const files: Any[] = [];
  const here: Person[] = [await join(app, copy())];
  let slot = 0;
  const say = (p: Person) => {
    const from = p.session.log.length, v = `v${slot}`, own: Edit = { slot, v, ops: [] };
    A.edit(p.store, slot++, v);
    p.session.flush?.();
    for (const o of p.session.log.slice(from)) if (o.a === p.session.actor) own.ops.push(`${o.a}:${o.s}`);
    p.edits.push(own); relay.edits.push(own);
  };
  const cut = (p: Person) => { p.tr.backoff = 3 + rnd() * 30; p.tr.ws?.cut?.(); };
  for (let step = 0; step < 70; step++) {
    const p = pick(here), r = rnd();
    if (r < 0.34) for (let n = 1 + Math.floor(rnd() * 3); n && slot < SLOTS; n--) say(p);
    else if (r < 0.52) cut(p);
    else if (r < 0.60) files.push(saved(p));
    else if (r < 0.74 && here.length < 5) here.push(await join(app, files.length && rnd() < 0.75 ? JSON.parse(JSON.stringify(pick(files))) : copy()));
    else if (r < 0.80) { const f = saved(p); leave(app, p); here[here.indexOf(p)] = await join(app, f); }
    else if (r < 0.88 && here.length > 1) { leave(app, p); here.splice(here.indexOf(p), 1); } // without saving
    else if (r < 0.94) { relay.full = relay.full ? 0 : 0.5; if (!relay.full) for (const q of here) cut(q); } // space again: the server hangs up
    if (loses && rnd() < 0.05) backup = await relay.run(async () => ({ store: [...relay.state.store].map(([k, v]) => [k, structuredClone(v)] as [string, unknown]), stored: [...relay.stored] }));
    if (loses && rnd() < 0.05) {
      await anew(relay, rnd() < 0.5 ? backup : undefined);
      for (const q of here) q.tr.backoff = 3 + rnd() * 30;
      if (rnd() < 0.5) here.push(await join(app, copy())); // with an old copy, and there first
    }
    if (rnd() < 0.6) await sleep(rnd() * 25);
  }
  relay.full = 0;
  for (const p of here) cut(p);
  await sleep(2); // they know that they are cut off
  // all that these people have to say is stored, and what they have from others
  const said = (p: Person) => !p.session.forkOwed && p.session.log.every((o: Any) => relay.stored.has(`${o.a}:${o.s}`)) && p.edits.every((e) => e.ops.every((o) => relay.stored.has(o)));
  const told = await until(() => here.every((p) => p.tr.status === 'open' && !p.tr.inReplay && said(p)));
  // An edit whose author had an earlier one refused, and left, waits for that one.
  const whole = (e: Edit) => e.ops.length > 0 && e.ops.every((o) => { const [a, s] = o.split(':'); for (let n = 1; n <= +s; n++) if (!relay.stored.has(`${a}:${n}`)) return false; return true; });
  const held = new Set(here.flatMap((p) => relay.edits.filter((e) => A.read(p.store.doc, e.slot) === e.v)));
  for (const p of here) leave(app, p);
  await relay.queue;
  const acked = relay.edits.filter((e) => loses ? held.has(e) : whole(e) || relay.kept.has(e));
  const fresh = await join(app, copy());
  const missing = () => acked.filter((e) => A.read(fresh.store.doc, e.slot) !== e.v);
  await until(() => !missing().length, 1500);
  const lost = missing().map((e) => e.v);
  leave(app, fresh);
  await until(() => !relay.links.size, 500);
  return { told, lost, bad: relay.bad, snaps: relay.snaps, acked: acked.length, edits: relay.edits.length };
}

/** A's edit is refused, but is in the snapshot A stores. A comes back and sees it there:
 *  nobody else has it, so unless A sends it again, the next snapshot is without it. */
async function onlyInASnapshot(app: string, kind: 'w' | 'r') {
  const A = APPS[app], relay = net = new Relay(() => 1, A.read);
  slow = () => 0;
  let collab: Any = await (await import('../kernel/src/sync/online.ts')).mintCollab();
  collab.room = collab.room.replace(/^wss?:\/\/[^/]+\/d\/w/, `ws://relay.test/d/${kind}`);
  if (kind === 'r') collab = { room: collab.room, key: collab.key, on: true };
  relay.key = await crypto.subtle.importKey('raw', dec(collab.key), 'AES-GCM', false, ['decrypt']);
  const copy = () => JSON.parse(JSON.stringify({ ...A.base(), collab }));
  const seq = () => (relay.state.store.get('seq') as number) ?? 0;
  const open = (p: Person) => until(() => p.tr.status === 'open' && !p.tr.inReplay && !p.tr.proofP);
  const say = (p: Person, slot: number) => { A.edit(p.store, slot, `v${slot}`); p.session.flush?.(); };
  const a = await join(app, copy());
  await open(a);
  const b = await join(app, copy());
  await open(b);
  say(b, 1);
  await until(() => A.read(a.store.doc, 1) === 'v1');
  relay.editsFull = true;
  say(a, 2);
  await until(() => !a.tr.awaitingAck.length && !a.tr.edits.size && !a.tr.building);
  await a.tr.uploadSnapshot();
  await until(() => relay.snaps > 0 && (relay.state.store.get('snap') as Any).q === seq());
  relay.editsFull = false;
  const refused = seq() === 1 && A.read((await relay.open(relay.state.store.get('snap') as Any)).doc, 2) === 'v2' && A.read(b.store.doc, 2) !== 'v2';
  a.tr.backoff = 150; a.tr.ws.cut(); // B goes on, and is away when A is back
  say(b, 3); await until(() => seq() === 2);
  say(b, 5); await until(() => b.tr.bookmark.at() === 3);
  b.tr.backoff = 700; b.tr.ws.cut();
  await sleep(5);
  await open(a); await sleep(200);
  leave(app, a);
  await open(b); await sleep(50);
  await b.tr.uploadSnapshot();
  await sleep(100);
  leave(app, b);
  await relay.queue;
  const fresh = await join(app, copy());
  const good = await until(() => [1, 2, 3, 5].every((n) => A.read(fresh.store.doc, n) === `v${n}`), 1500);
  leave(app, fresh);
  await until(() => !relay.links.size, 500);
  return { refused, good };
}
for (const app of ['slides', 'dash']) for (const kind of ['w', 'r'] as const) {
  const { refused, good } = await onlyInASnapshot(app, kind);
  ok(refused, `${app}, ${kind}: positive control: the edit was refused, and is only in the snapshot`);
  ok(good, `${app}, ${kind}: an edit that was only in its author's snapshot is sent again when the author is back`);
  console.log(`  ${refused && good ? 'ok  ' : 'FAIL'}  ${app}, ${kind} rooms: an edit that was refused, and got into a snapshot, is still sent`);
}

const from = process.env.SEED ? +process.env.SEED : 1, seeds = +(process.env.SEEDS ?? (process.env.SEED ? 1 : 6));
for (const app of ['slides', 'dash']) for (const [kind, loses] of [['w', false], ['r', false], ['w', true], ['r', true]] as const) {
  const name = `${app}, ${kind} rooms${loses ? ' made anew' : ''}`;
  const sum = { snaps: 0, acked: 0, edits: 0 }, wrong: string[] = [];
  for (let seed = from; seed < from + seeds; seed++) {
    const r = await story(app, kind, seed, loses);
    sum.snaps += r.snaps; sum.acked += r.acked; sum.edits += r.edits;
    if (r.bad.length) wrong.push(`seed ${seed}: ${r.bad.length} left out of a snapshot, first: ${r.bad[0]}`);
    if (!r.told) wrong.push(`seed ${seed}: someone who stayed still has an edit the relay lacks`);
    if (r.lost.length) wrong.push(`seed ${seed}: a fresh copy lacks ${r.lost.slice(0, 6).join(', ')}${r.lost.length > 6 ? `, … (${r.lost.length})` : ''}`);
  }
  ok(!wrong.length, `${name}:\n      ${wrong.slice(0, 8).join('\n      ')}`);
  console.log(`  ${wrong.length ? 'FAIL' : 'ok  '}  ${name}: ${sum.edits} edits, ${sum.acked} ${loses ? 'still held' : 'acknowledged'}, ${sum.snaps} snapshots, over ${seeds} seeds`);
  ok(sum.acked > seeds * 10 && sum.snaps > seeds * 2, `${name}: too little happened to mean anything`);
}
finish('sync-acked');
