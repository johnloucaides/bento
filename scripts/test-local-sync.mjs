#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The sync server people run on their own computer (server/local-sync).
//
//   node scripts/test-local-sync.mjs
//
// The relay's own rules have their own rigs, and this one runs them again on
// this server's storage ([relay]). What is new here is the ground under it, so
// that is what the rows are about:
//
//   [built]    the versioned file runs alone in an empty folder, says its
//              address, and listens to this computer only until told otherwise
//   [page]     the status page; the data folder is not told to other computers
//   [who]      pages of other websites and borrowed names are refused
//   [paths]    nothing in an address chooses a file
//   [frames]   the WebSocket framing, against raw bytes and Node's own client
//   [floods]   connections, messages and readers that never read are bounded,
//              and a refused connection leaves no room behind; one computer's
//              silent connections do not keep another one out, nor do
//              the new documents it makes, nor what it makes the server do
//   [memory]   who fills it with messages they never finish is dropped, not the
//              person who types; from one address or from many; a
//              message in tiny pieces takes no more than it is counted for
//   [disk]     past the limit edits and pictures are refused by name, what is
//              there stays, and a snapshot makes space again; small edits are no
//              exception; who was refused is called back when there is space;
//              one computer on the network cannot use it up for the others
//   [stored]   an ack means stored: kill -9 straight after it, and the edit is
//              there; a full disk is never acknowledged, and recovers
//   [expiry]   30 idle days end a room and its pictures; time the server was
//              switched off does not end it at the next start
//   [show]     a show whose presenter was cut off by a restart ends
//   [pictures] upload, fetch, dedupe, cut-off uploads, limits; many of them do
//              not use up what opening documents may
//   [quiet]    nothing printed names a document or a token
//   [relink]   the page's "use this server" changes the address and nothing else

import { execFile, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { Agent, request } from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { LocalRelay, lanAddresses } = await import('../server/local-sync/src/host.mjs')
const { statusPage } = await import('../server/local-sync/src/page.mjs')
const { relink } = await import('../server/local-sync/src/relink.mjs')

let checks = 0, failures = 0
const ok = (c, m) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }
const H = (s) => console.log(`\n${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(10) } }

const tmp = mkdtempSync(join(tmpdir(), 'bento-local-sync-'))
let dirs = 0
const newDir = () => join(tmp, `d${++dirs}`)
const opened = new Set()
const start = async (o = {}) => {
  const r = await new LocalRelay({ dir: newDir(), port: 0, ...o }).start()
  opened.add(r)
  return r
}
const stop = async (r) => { opened.delete(r); await r.stop() }

const TOK = 'tok0123456789abcd'
/** Node's own WebSocket client, an implementation we did not write. */
async function join_(port, room, { tok = TOK, query = '', headers, wait = true, host = '127.0.0.1' } = {}) {
  const ws = new WebSocket(`ws://${host}:${port}/d/${room}?tok=${tok}${query}`, headers ? { headers } : undefined)
  const c = { ws, got: [], code: null, open: false }
  ws.onmessage = (e) => c.got.push(e.data === 'pong' ? { pong: 1 } : JSON.parse(e.data))
  ws.onopen = () => { c.open = true }
  ws.onclose = (e) => { c.code ||= e.code }
  ws.onerror = () => { c.code ??= 0 } // refused before it opened: no close event follows
  c.send = (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o))
  c.find = (f) => until(() => c.got.find(f))
  if (wait) await until(() => c.code !== null || c.got.some((f) => f.ctl === 'ready'))
  return c
}

/** A client of raw bytes, for what no real client would send. */
async function raw(port, room = 'rRAW', { headers = '', tok = TOK, from } = {}) {
  const s = net.connect({ port, host: '127.0.0.1', localAddress: from })
  const c = { s, in: Buffer.alloc(0), closed: false }
  s.on('error', () => {})
  s.on('close', () => { c.closed = true })
  s.on('data', (b) => { c.in = Buffer.concat([c.in, b]) })
  s.write(`GET /d/${room}?tok=${tok} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${headers}\r\n`)
  await until(() => c.in.includes('\r\n\r\n') || c.closed)
  const end = c.in.indexOf('\r\n\r\n')
  c.head = c.in.subarray(0, end).toString()
  c.in = c.in.subarray(end + 4)
  c.frame = (b0, payload, { mask = true, len } = {}) => {
    const p = Buffer.from(payload)
    const n = len ?? p.length
    const h = n < 126 ? Buffer.from([b0, n]) : n < 65536 ? Buffer.from([b0, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([b0, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b })()])
    if (!mask) return s.write(Buffer.concat([h, p]))
    h[1] |= 0x80
    const k = Buffer.from([1, 2, 3, 4])
    s.write(Buffer.concat([h, k, p.map((x, i) => x ^ k[i & 3])]))
  }
  /** the server's frames so far: [opcode, payload] */
  c.frames = () => {
    const out = []
    let b = c.in
    while (b.length >= 2) {
      let n = b[1] & 127, at = 2
      if (n === 126) { n = b.readUInt16BE(2); at = 4 } else if (n === 127) { n = Number(b.readBigUInt64BE(2)); at = 10 }
      if (b.length < at + n) break
      out.push([b[0] & 15, b.subarray(at, at + n)])
      b = b.subarray(at + n)
    }
    return out
  }
  c.closeCode = () => until(() => { const f = c.frames().find((x) => x[0] === 8); return f ? f[1].readUInt16BE(0) : c.closed ? -1 : 0 })
  return c
}

const http = (port, path, init) => new Promise((res, rej) => {
  // not fetch: it tidies the path and refuses to send some headers
  const s = net.connect(port, init?.host ?? '127.0.0.1')
  let b = Buffer.alloc(0)
  s.on('data', (d) => { b = Buffer.concat([b, d]) })
  s.on('error', rej)
  s.on('close', () => { const t = b.toString('latin1'); res({ status: Number(t.slice(9, 12)), text: t }) })
  const h = { host: 'localhost', connection: 'close', ...init?.headers }
  s.write(`${init?.method ?? 'GET'} ${path} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`)
  if (init?.body) s.write(init.body)
})
const op = (n, size = 20) => ({ k: `f${n}`, p: 1, i: `iv${n}`, d: 'x'.repeat(size) })

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })
const children = new Set()
// stopped from outside (a time limit, Ctrl+C): do not leave a server running
process.on('exit', () => { for (const p of children) p.kill('SIGKILL'); rmSync(tmp, { recursive: true, force: true }) })
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130))
async function run(file, args) {
  const p = spawn(process.execPath, [file, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(p)
  const c = { p, out: '', code: null }
  p.stdout.on('data', (d) => { c.out += d })
  p.stderr.on('data', (d) => { c.out += d })
  p.on('exit', (code, sig) => { c.code = code ?? sig; children.delete(p) })
  await until(() => c.code !== null || c.out.includes('press Ctrl+C'), 10000)
  return c
}

try {
  console.log('\n[relay] the relay’s own rigs start on this server’s storage; their result is below')
  // side by side with the rest: they are most of this rig's time
  const relayRigs = ['test-relay-auth.ts', 'test-relay-broadcast.ts'].map((rig) => new Promise((done) => {
    execFile(process.execPath, [join(root, 'scripts', rig)], { env: { ...process.env, BENTO_RELAY_STORE: 'local' }, maxBuffer: 1e8 }, (e, out, err) => done({ rig, good: !e && /ALL PASS \(\d+ checks\)/.test(out), said: /ALL PASS.*|\d+ FAILURES.*/.exec(out)?.[0] ?? err.slice(0, 300) }))
  }))

  H('[built] one file, on its own')
  const { version } = JSON.parse(readFileSync(join(root, 'server/local-sync/package.json'), 'utf8'))
  const made = spawnSync(process.execPath, [join(root, 'scripts/build-local-sync.mjs'), '--out', join(tmp, 'build')], { encoding: 'utf8' })
  ok(made.status === 0, `it builds ${made.stderr.trim()}`)
  const names = readdirSync(join(tmp, 'build'))
  ok(names.length === 4 && names.every((n) => n.includes(`-v${version}.`)), `every file is named with version ${version}: ${names.join(', ')}`)
  const built = readFileSync(join(tmp, 'build', `bento-sync-server-v${version}.mjs`), 'utf8')
  const lines = (s) => new Set(s.split('\n').map((l) => l.trim().replace(/['"]/g, '').replace(/[;,]$/, '')).filter((l) => l && !l.startsWith('//')))
  const have = lines(built)
  const relaySrc = readFileSync(join(root, 'server/sync-worker/src/worker.js'), 'utf8')
  const mustHave = [...relaySrc.matchAll(/ctl === '(\w+)'|code, '([\w-]+)'|refuse\(ws, '([\w-]+)'/g)].map((m) => m[1] ?? m[2] ?? m[3])
  ok(mustHave.length > 8 && mustHave.every((w) => built.includes(`"${w}"`)) && have.size > 500, `the relay inside it is server/sync-worker’s (${new Set(mustHave).size} protocol words found)`)
  // An old Node reads the whole file before any of it runs: a name its modules do not
  // have, or syntax it does not know, and the person sees that instead of "too old".
  // Run by hand on 14.21, 16.20, 18.12, 20.20 and 23.3; these are what broke it there.
  const names14 = 'createHash createReadStream createRequire createServer createWriteStream dirname fileURLToPath hostname isIP join mkdirSync networkInterfaces open randomBytes Readable readdirSync rename resolve rmSync stat statSync unlink'.split(' ')
  const taken = [...built.matchAll(/^import (?:\w+, )?\{([^}]+)\} from "(node:[\w/]+)"/gm)]
  const tooNew = taken.flatMap((m) => m[1].split(',').map((n) => n.trim().split(' as ')[0]).filter((n) => !names14.includes(n)).map((n) => `${n} from ${m[2]}`))
  ok(taken.length > 5 && !tooNew.length && !/from "node:(?:stream\/promises|sqlite)"/.test(built) && !/(?:\?\?|\|\||&&)=(?!=)/.test(built.replace(/(["'`/]).*?\1/g, '')), `an old Node can read the file ${tooNew.join(', ')}`)
  const alone = newDir() + '-alone'
  spawnSync('mkdir', ['-p', alone])
  const file = join(alone, `bento-sync-server-v${version}.mjs`)
  copyFileSync(join(tmp, 'build', `bento-sync-server-v${version}.mjs`), file)
  const port = await freePort()
  let srv = await run(file, ['--port', String(port)])
  ok(srv.out.includes(`ws://localhost:${port}`) && srv.out.includes(`http://localhost:${port}/`), 'it starts with nothing beside it and says its address')
  ok(!/warning/i.test(srv.out), 'with no warnings to puzzle over')
  ok(existsSync(join(alone, 'bento-sync-data', 'rooms.sqlite')), 'its data is in bento-sync-data beside it')
  const lan = lanAddresses()[0]
  const reach = (h) => new Promise((r) => { const s = net.connect({ port, host: h, timeout: 1500 }); s.on('connect', () => { s.destroy(); r(true) }); s.on('error', () => r(false)); s.on('timeout', () => { s.destroy(); r(false) }) })
  ok(await reach('127.0.0.1'), 'this computer reaches it')
  if (lan) ok(!(await reach(lan)), 'by its network address nobody does (no --lan)')
  else console.log('  note  this computer has no network address, so there is none to refuse')
  const again = await run(file, ['--port', String(port), '--data', newDir()])
  ok(again.code === 1 && again.out.includes('already in use') && !again.out.includes('    at '), 'a second one on the same port says so in words')
  const two = await run(file, ['--port', String(await freePort())])
  ok(two.code === 1 && two.out.includes('already running'), 'and one on the same data folder too')
  const pretend = (v) => {
    const s = spawnSync(process.execPath, ['--import', `data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${v}'})`, file, '--data', join(file, 'no')], { encoding: 'utf8', timeout: 10_000 }) // no such folder: past the check, it stops there
    return s.stderr.includes(`needs Node 22.13 or newer. You have ${v}`) ? 'old' : s.stderr.includes('data folder could not be made') ? 'fine' : s.stderr
  }
  ok(['18.12.0', '22.12.0', '23.3.0'].every((v) => pretend(v) === 'old') && ['22.13.0', '23.4.0', '24.0.0'].every((v) => pretend(v) === 'fine'), 'a Node without the built-in SQLite is told which one is needed')
  const bad = await run(file, ['--prot', '1'])
  ok(bad.code === 1 && bad.out.includes('not an option'), 'an unknown option is refused, not ignored')

  if (process.platform !== 'win32') {
    const s = spawnSync('sh', [join(tmp, 'build', `start-bento-sync-server-v${version}.sh`), '--version'], { input: '\n', encoding: 'utf8' })
    ok(s.status === 0 && s.stdout.startsWith(version + '\n'), 'the Linux starter starts it')
  }
  if (lan) {
    const r = await start({ lan: true })
    const page = await http(r.port, '/', { headers: { host: `${lan}:${r.port}` } })
    const there = await new Promise((yes) => { const w = new WebSocket(`ws://${lan}:${r.port}/d/rLAN?tok=${TOK}`); w.onmessage = () => { yes(true); w.close() }; w.onerror = () => yes(false) })
    ok(there && page.status === 200 && page.text.includes(`ws://${lan}:${r.port}`), 'with --lan its network address works, and the page names it')
    await stop(r)
  }

  H('[stored] an ack means stored')
  {
    const a = await join_(port, 'rCRASH')
    for (let n = 1; n <= 40; n++) a.send(op(n, 5000))
    await until(() => a.got.filter((f) => f.ctl === 'ack').length >= 15)
    srv.p.kill('SIGKILL')
    const acked = a.got.filter((f) => f.ctl === 'ack').length
    await until(() => srv.code !== null && a.code !== null)
    srv = await run(file, ['--port', String(port)])
    const b = await join_(port, 'rCRASH')
    const ops = b.got.filter((f) => f.d)
    ok(acked >= 15 && ops.length >= acked, `killed with ${acked} edits acknowledged: ${ops.length} are there after the restart`)
    ok(ops.every((f, x) => f.q === x + 1 && f.i === `iv${x + 1}`) && b.got.at(-1).q === ops.length, 'in order, with no gap, and the room’s count agrees')
    ok((await join_(port, 'rCRASH', { tok: 'someothertoken000' })).code !== null, 'and the room still knows its token')
    b.ws.close()
  }
  {
    const r = await start()
    const a = await join_(r.port, 'rFULL')
    a.send(op(1)); await a.find((f) => f.ctl === 'ack')
    const pages = r.store.db.prepare('PRAGMA page_count').get().page_count
    r.store.db.exec(`PRAGMA max_page_count = ${pages + 2}`)
    a.send(op(2, 200_000))
    await until(() => a.code !== null)
    ok(a.code === 1011 && a.got.filter((f) => f.ctl === 'ack').length === 1, `a full disk: the edit is not acknowledged and the connection ends (${a.code})`)
    ok(statusPage(r.status(true)).html.includes('could not save'), 'and the status page says so')
    r.store.db.exec('PRAGMA max_page_count = 1000000')
    const b = await join_(r.port, 'rFULL', { query: '&since=0' })
    ok(b.got.filter((f) => f.d).length === 1, 'nothing half-stored is left')
    b.send(op(3)); const ack = await b.find((f) => f.ctl === 'ack')
    ok(ack?.q === 2, 'and with space again it goes on where it was')
    await stop(r)
  }

  H('[page] the status page')
  {
    const r = await start({ version: '9.9.9' })
    const p = await http(r.port, '/')
    ok(p.status === 200 && p.text.includes('Running') && p.text.includes('9.9.9') && p.text.includes(`ws://localhost:${r.port}`), 'says it runs, its version and the address')
    ok(p.text.includes(r.store.dir) && !statusPage(r.status(false)).html.includes(r.store.dir), 'this computer is told the data folder, others are not')
    ok(/content-security-policy: default-src 'none'/.test(p.text) && !/https?:\/\/(?!localhost)/.test(p.text.split('\r\n\r\n')[1].replace(/\^\(wss\?.*/g, '')), 'it loads nothing from anywhere')
    ok((await http(r.port, '/favicon.ico')).status === 404, 'there is nothing else to ask for')
    await stop(r)
  }

  H('[who] other websites, borrowed names')
  {
    const r = await start({ origins: ['https://docs.example'] })
    const blob = `/b/rX/${'k'.repeat(24)}?tok=${TOK}`
    const knock = async (origin) => { const c = await raw(r.port, 'rWHO', { headers: `Origin: ${origin}\r\n` }); c.s.destroy(); return c.head.slice(9, 12) }
    const from = async (origin) => [await knock(origin), String((await http(r.port, blob, { headers: { origin } })).status), String((await http(r.port, blob, { method: 'OPTIONS', headers: { origin } })).status)].join(' ')
    ok(await from('https://evil.example') === '403 403 403', 'a page of another website: no socket, no picture, no preflight')
    ok(await from('http://192.168.1.9') === '403 403 403', 'nor one of another machine')
    for (const o of ['http://127.0.0.1.evil.example', 'http://127.0.0.1.evil.example:8787', 'http://127.evil.example', 'http://localhost.evil.example', 'https://127.0.0.1']) ok(await from(o) === '403 403 403', `${o}: refused, whatever its name begins with`)
    for (const o of ['null', 'file://', 'http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173', 'https://docs.example']) ok(await from(o) === '101 403 204', `${o} is let in (and still needs the document’s token)`)
    for (const h of ['evil.example', 'localhost.evil.example', '']) ok((await http(r.port, '/', { headers: { host: h } })).status >= 400, `called "${h}": refused`)
    for (const h of [`localhost:${r.port}`, '127.0.0.1', `[::1]:${r.port}`]) ok((await http(r.port, '/', { headers: { host: h } })).status === 200, `called "${h}": answered`)
    await stop(r)
  }

  H('[paths] an address never chooses a file')
  {
    const r = await start()
    const key = 'k'.repeat(24)
    for (const p of ['/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/rooms.sqlite', `/b/../${key}?tok=${TOK}`, `/b/%2e%2e/${key}?tok=${TOK}`, `/b/..%2f..%2fx/${key}?tok=${TOK}`, `/b/rX/..%2f..%2f${key}?tok=${TOK}`, `//evil/b/rX/${key}`, 'http://evil/b/rX/' + key]) {
      const a = await http(r.port, p)
      ok(a.status >= 400 && !/root:|SQLite/.test(a.text), `${p.slice(0, 40)} → ${a.status}`)
    }
    const c = await join_(r.port, '..')
    ok(c.got.length === 0, 'a room called ".." is not one')
    const d = await join_(r.port, 'r..')
    ok(d.got[0]?.ctl === 'ready', 'one called "r.." is just a name')
    const body = Buffer.from('ciphertext')
    ok((await http(r.port, `/b/r../${key}?tok=${TOK}`, { method: 'PUT', headers: { 'content-length': body.length }, body })).status === 200, 'and takes a picture')
    const stored = readdirSync(join(r.store.dir, 'pictures'), { recursive: true }).map(String)
    ok(stored.length === 2 && /[0-9a-f]{64}$/.test(stored.find((x) => x.length > 2)), 'stored under a name made of 0-9 and a-f only')
    await stop(r)
  }

  H('[frames] the WebSocket framing')
  {
    const r = await start()
    const a = await raw(r.port)
    ok(a.head.startsWith('HTTP/1.1 101') && /sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/i.test(a.head), 'the handshake answers RFC 6455’s own example')
    const peer = await join_(r.port, 'rRAW')
    const text = JSON.stringify({ i: 'é', d: '𝔘nicode' })
    const bytes = Buffer.from(text)
    a.frame(0x01, bytes.subarray(0, 8)); a.frame(0x89, 'hi'); a.frame(0x00, bytes.subarray(8, 9)); a.frame(0x80, bytes.subarray(9))
    const got = await peer.find((f) => f.d)
    ok(got?.i === 'é' && got.d === '𝔘nicode', 'a message in pieces, cut inside a character, with a ping between, arrives whole')
    ok(a.frames().some((f) => f[0] === 10 && f[1].toString() === 'hi'), 'and the ping is answered')
    a.frame(0x81, 'ping'); await until(() => a.frames().some((f) => f[1].toString() === 'pong'))
    ok(a.frames().some((f) => f[0] === 1 && f[1].toString() === 'pong'), 'so is the client’s own keepalive')
    a.frame(0x88, Buffer.from([0x03, 0xe8]))
    ok(await a.closeCode() === 1000 && await until(() => a.closed), 'a goodbye is answered, and the line closed')
    const one = async (what, code, fn) => { const c = await raw(r.port); fn(c); const g = await c.closeCode(); ok(g === code && await until(() => c.closed, 7000), `${what} → ${g}`) }
    await one('not masked', 1002, (c) => c.frame(0x81, '{}', { mask: false }))
    await one('a reserved bit', 1002, (c) => c.frame(0xc1, '{}'))
    await one('an unknown kind', 1002, (c) => c.frame(0x83, '{}'))
    await one('a piece of nothing', 1002, (c) => c.frame(0x80, '{}'))
    await one('a ping in pieces', 1002, (c) => c.frame(0x09, '{}'))
    await one('a long ping', 1002, (c) => c.frame(0x89, 'x'.repeat(126)))
    await one('not UTF-8', 1007, (c) => c.frame(0x81, Buffer.from([0xff, 0xfe])))
    await one('a message that says it is 33 MB', 1009, (c) => c.frame(0x82, 'start', { len: 33 * 1024 * 1024 }))
    await one('one that says it is 2^63 bytes', 1009, (c) => c.s.write(Buffer.from([0x81, 0xff, 0x80, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4])))
    peer.send(op('big', 2_500_000))
    const no = await peer.find((f) => f.ctl === 'refused')
    ok(no?.code === 'too-large' && no.k === 'fbig' && peer.code === null, 'a 2.5 MB edit is refused by the relay, by name, and the line stays up')
    peer.send(op('ok', 1_800_000))
    ok(!!(await peer.find((f) => f.ctl === 'ack')), 'and 1.8 MB goes through')
    ok((await until(() => r.budget.used === 0)) !== false && r.budget.used === 0, `the memory count comes back to nothing (${r.budget.used})`)
    for (const h of ['Sec-WebSocket-Key: short\r\n']) {
      const c = await raw(r.port, 'rRAW', { headers: h })
      ok(!c.head.startsWith('HTTP/1.1 101'), 'a broken handshake is refused')
    }
    await stop(r)
  }

  H('[floods] everything has an end')
  {
    const r = await start({ limits: { connections: 6, connectionsPerAddress: 5, messages: 300, backlog: 3_000_000, stallMs: 300, silenceMs: 2400, rooms: 3 } })
    const many = await Promise.all(Array.from({ length: 9 }, () => join_(r.port, 'rMANY')))
    ok(many.filter((c) => c.open).length === 5, `nine connections from one computer, five let in (${many.filter((c) => c.open).length})`)
    for (const c of many) c.ws.close()
    await until(() => r.conns.size === 0)
    const f = await join_(r.port, 'rMANY')
    for (let n = 0; n < 400; n++) f.send({ i: 'a', d: 'b' })
    await until(() => f.code !== null)
    ok(f.code === 1013, `400 messages at once end the connection (${f.code})`)
    // refused by the relay: it must not leave anything on the disk
    const before = r.store.rooms
    for (const q of ['&w=short', `&w=${'A'.repeat(87)}`, `&ivr=audience&w=${'A'.repeat(87)}`]) await join_(r.port, 'w' + 'B'.repeat(43), { query: q })
    await sleep(50)
    ok(r.store.rooms === before && !r.store.has('w' + 'B'.repeat(43)), 'connections the relay refuses leave no room behind')
    await join_(r.port, 'rTWO'); await join_(r.port, 'rTHREE')
    const full = await join_(r.port, 'rFOUR')
    ok(!full.open && (await join_(r.port, 'rTWO')).open, 'past the limit new documents are refused and known ones are not')
    // someone who takes nothing
    for (const c of [...r.conns.keys()]) c.terminate()
    await until(() => r.conns.size === 0)
    const slow = await raw(r.port, 'rTWO'); slow.s.pause()
    const quick = await join_(r.port, 'rTWO')
    for (let n = 0; n < 5; n++) quick.send(op(n, 1_500_000))
    ok(await until(() => r.conns.size === 1, 12000) && quick.code === null, 'a reader that never reads is cut off, the others go on')
    const mute = await raw(r.port, 'rTWO')
    ok(await until(() => mute.closed, 9000), 'and so is one that never answers a ping')
    ok(quick.code === null, 'while one that does answer stays')
    await stop(r)
  }
  if (process.platform === 'linux') { // where every 127.x.x.x is this computer
    const r = await start({ limits: { connections: 6, socketsPerAddress: 15, firstRequestMs: 700 } })
    const silent = []
    let reopen = true
    const open = (n) => {
      const s = net.connect({ port: r.port, host: '127.0.0.1', localAddress: '127.0.0.2' })
      silent[n] = s
      s.on('error', () => {})
      s.on('close', () => { if (reopen) setTimeout(open, 100, n) })
    }
    for (let n = 0; n < 150; n++) open(n)
    await sleep(500)
    let answered = 0
    for (let n = 0; n < 15; n++) { answered += await http(r.port, '/').then((p) => p.status === 200, () => 0); await sleep(100) }
    ok(answered === 15, `another computer opens 150 connections, says nothing, and opens each again when it is closed: this one is answered ${answered} times of 15`)
    ok((await join_(r.port, 'rHERE')).open, 'and opens a document')
    reopen = false
    ok(await until(() => silent.every((s) => s.destroyed)), 'silent connections are closed')
    const drip = net.connect(r.port, '127.0.0.1')
    drip.on('error', () => {})
    drip.write('GET / HTTP/1.1\r\nx-a: ')
    const t = setInterval(() => { if (drip.writable) drip.write('a') }, 50)
    ok(await until(() => drip.destroyed, 3000), 'and so is one that never comes to the end of its question')
    clearInterval(t)
    await stop(r)
  }

  if (process.platform === 'linux') { // where every 127.x.x.x is this computer
    const r = await start({ limits: { newRoomsPerAddress: 20, rooms: 25 } })
    const heads = []
    const open = async (room, from) => { const c = await raw(r.port, room, { from, headers: 'Origin: null\r\n' }); heads.push(c.head.split('\r\n')[0]); c.s.destroy(); return c.head.startsWith('HTTP/1.1 101') }
    let made = 0
    for (let n = 0; n < 40; n++) made += await open(`rFLOOD${n}`, '127.0.0.2')
    ok(made === 20 && r.store.rooms === 20 && heads.at(-1).includes(' 429 '), `one computer opens 40 new documents, 20 an hour are allowed: ${made} are made, then "${heads.at(-1)}"`)
    ok(await open('rFLOOD3', '127.0.0.2') && await open('rMINE', '127.0.0.1'), 'it can still open those it made, and another computer a new one')
    ok(!statusPage(r.status(true)).html.includes('takes no new documents'), 'positive control: the page has nothing to say yet')
    for (let n = 0; n < 6; n++) await open(`rMORE${n}`, '127.0.0.3')
    const page = statusPage(r.status(true)).html
    ok(r.store.rooms === 25 && heads.at(-1).includes(' 507 ') && page.includes('takes no new documents') && !page.includes('stores no new changes'), 'and when all of them together are too many, the page says so')
    await stop(r)
  }

  if (process.platform === 'linux') { // where every 127.x.x.x is this computer
    // 30 connections to one room, 10 tiny messages each: 8,700 copies to make, for 6 kB
    const r = await start({ limits: { workPerAddress: 3000 } })
    const crowd = await Promise.all(Array.from({ length: 30 }, () => raw(r.port, 'rCROWD', { from: '127.0.0.2' })))
    const me = await join_(r.port, 'rME'), you = await join_(r.port, 'rME')
    await sleep(1200) // what opening cost is paid off
    const copies = () => crowd.reduce((n, c) => n + c.frames().filter((f) => f[1].includes('"i":"flood"')).length, 0)
    const began = Date.now()
    for (const c of crowd) for (let n = 0; n < 10; n++) c.frame(0x81, JSON.stringify({ i: 'flood', d: String(n) }))
    let slowest = 0
    for (let n = 0; n < 8; n++) {
      const t = Date.now()
      me.send(op(`mine${n}`))
      await until(() => you.got.some((f) => f.i === `ivmine${n}`))
      slowest = Math.max(slowest, Date.now() - t)
      await sleep(40)
    }
    const early = copies()
    ok(early > 0 && early < 8700 && slowest < 300, `one computer’s messages to a crowded room wait their turn (${early} of 8700 copies made after ${Date.now() - began} ms), and another’s edits do not (${slowest} ms)`)
    ok(await until(() => copies() === 8700, 9000) && crowd.every((c) => !c.closed), `all of them arrive (${copies()}, after ${Date.now() - began} ms), and nobody is disconnected`)
    // a room with much in it, opened again and again
    const fat = await raw(r.port, 'rFAT', { from: '127.0.0.3' })
    for (let n = 0; n < 4; n++) fat.frame(0x81, JSON.stringify(op(n, 1_800_000)))
    ok(await until(() => fat.frames().filter((f) => f[1].includes('"ack"')).length === 4, 9000), 'positive control: a room of 7 MB')
    await sleep(1500)
    const from = Date.now()
    await Promise.all(Array.from({ length: 4 }, () => raw(r.port, 'rFAT', { from: '127.0.0.3' })))
    const took = Date.now() - from
    const t = Date.now()
    ok((await join_(r.port, 'rME')).open && Date.now() - t < 500 && took > 1500, `one computer opens it four times at once: one after another (${took} ms), and another computer does not wait (${Date.now() - t} ms)`)
    await stop(r)

    // Many people behind one address, more than its share allows. It was served one
    // message per round of waiting, so nothing there got through while they went on;
    // and what had waited came out at once, past what the relay takes from one
    // connection, and the relay ignores the rest without a word.
    const worker = readFileSync(join(root, 'server/sync-worker/src/worker.js'), 'utf8')
    const { LIMITS } = await import('../server/local-sync/src/host.mjs')
    const theirs = (name) => Number(new RegExp(`const ${name} = ([\\d_]+)`).exec(worker)?.[1].replaceAll('_', ''))
    ok(theirs('RATE_BURST') === LIMITS.relayMessages && theirs('RATE_WINDOW_MS') === LIMITS.relayWindowMs, 'the pace kept here is the one the relay accepts')
    const y = await start({ limits: { workPerAddress: 3000 } })
    const acks = (c) => c.frames().filter((f) => f[1].includes('"ack"')).length
    const here = await raw(y.port, 'rHERE', { from: '127.0.0.6' })
    const many = await Promise.all(Array.from({ length: 30 }, () => raw(y.port, 'rBUSY', { from: '127.0.0.6' })))
    const eager = await raw(y.port, 'rEAGER', { from: '127.0.0.7' })
    for (let n = 0; n < 230; n++) eager.frame(0x81, JSON.stringify(op(n)))
    let going = true
    const talk = Promise.all(many.map(async (c) => { while (going) { c.frame(0x81, JSON.stringify({ i: 'busy', d: '' })); await sleep(100) } }))
    await sleep(1500)
    let longest = 0
    for (let n = 0; n < 4; n++) {
      const t = Date.now()
      here.frame(0x81, JSON.stringify(op(n)))
      await until(() => acks(here) > n, 4000)
      longest = Math.max(longest, Date.now() - t)
    }
    ok(acks(here) === 4 && longest < 2500, `an address past its share is slowed, not stopped: an edit there takes at most ${longest} ms`)
    const bye = await raw(y.port, 'rBYE', { from: '127.0.0.6' })
    for (let n = 0; n < 5; n++) bye.frame(0x81, JSON.stringify(op(`bye${n}`)))
    bye.frame(0x88, Buffer.from([3, 232]))
    await sleep(500)
    going = false
    await talk
    const after = await join_(y.port, 'rBYE')
    ok(await until(() => after.got.filter((f) => /bye/.test(f.i ?? '')).length === 5, 9000), 'edits sent just before a goodbye are stored, behind all that')
    ok(await until(() => acks(eager) === 230, 13_000), `230 edits at once on one connection are all stored, at the relay’s pace (${acks(eager)})`)
    await stop(y)

    // told that it sent too much, it was read from for 5 s more, uncounted
    const z = await start()
    const me2 = await join_(z.port, 'rME'), you2 = await join_(z.port, 'rME')
    const flood = Buffer.concat(Array(12_000).fill(Buffer.from([0x81, 0x80, 0, 0, 0, 0])))
    const rude = await Promise.all(Array.from({ length: 20 }, () => raw(z.port, 'rRUDE', { from: '127.0.0.5' })))
    const ping = Buffer.concat(Array(2001).fill(Buffer.concat([Buffer.from([0x81, 0x84, 0, 0, 0, 0]), Buffer.from('ping')])))
    for (const c of rude) { c.s.write(ping); const go = () => { while (!c.closed && c.s.write(flood)); }; c.s.on('drain', go); go() }
    await sleep(300)
    let most = 0
    for (let n = 0; n < 12; n++) {
      const t = Date.now()
      me2.send(op(`z${n}`))
      await until(() => you2.got.some((f) => f.i === `ivz${n}`), 5000)
      most = Math.max(most, Date.now() - t)
      await sleep(100)
    }
    ok(most < 400, `whoever sends too much is not read from any more: another’s edits take at most ${most} ms`)
    for (const c of rude) c.s.destroy()
    await stop(z)

    // a few bytes that make the relay read a large snapshot back, and pings, which never reach a room
    const w = await start()
    const slow = async (n) => {
      let most = 0
      for (let x = 0; x < n; x++) {
        const at = Date.now()
        a.send(op(`w${n}-${x}`))
        await until(() => b.got.some((f) => f.i === `ivw${n}-${x}`), 9000)
        most = Math.max(most, Date.now() - at)
        await sleep(100)
      }
      return most
    }
    const a = await join_(w.port, 'rME'), b = await join_(w.port, 'rME')
    const snaps = []
    for (let n = 0; n < 40; n++) {
      const c = await raw(w.port, `rSNAP${n}`, { from: '127.0.0.4' })
      c.frame(0x81, JSON.stringify(op('x')))
      c.frame(0x81, JSON.stringify({ snap: 1, q: 1, i: 'x', d: 'z'.repeat(1_800_000) }))
      snaps.push(c)
    }
    await sleep(3000)
    for (const c of snaps) for (let n = 0; n < 50; n++) c.frame(0x81, '{"snap":1,"q":1,"i":"x","d":"y"}')
    await sleep(200)
    const read = await slow(8)
    ok(read < 400, `2,000 tiny messages that each read 1.8 MB back wait their turn: another’s edits take at most ${read} ms`)
    for (const c of snaps) c.s.destroy()
    const pings = Buffer.concat(Array(8000).fill(Buffer.from([0x89, 0x80, 0, 0, 0, 0])))
    const loud = await Promise.all(Array.from({ length: 40 }, () => raw(w.port, 'rPING', { from: '127.0.0.5' })))
    let pongs = 0
    for (const c of loud) { c.s.on('data', (d) => { pongs += d.length / 2 }); c.s.write(pings) }
    const heard = await slow(20)
    ok(pongs > 0 && pongs < 100_000 && heard < 1000, `320,000 pings from one computer wait their turn too (${Math.round(pongs)} answered), and another’s edits take at most ${heard} ms`)
    for (const c of loud) c.s.destroy()
    await stop(w)
  }

  H('[memory] who fills it is who goes')
  {
    const edits = async (c, n, size) => { const had = c.got.filter((f) => f.ctl === 'ack').length; for (let x = 0; x < n; x++) { c.send(op(x, size)); await sleep(5) } return until(() => c.got.filter((f) => f.ctl === 'ack').length === had + n, 3000) }
    /** starts a message of `size` and never sends its last bytes */
    const hog = async (r, size, from) => { const c = await raw(r.port, 'rHOG', { from }); c.frame(0x81, Buffer.alloc(size - 10, 32), { len: size }); return c }
    let r = await start({ limits: { unfinishedPerAddress: 2_500_000 } })
    let person = await join_(r.port, 'rPERSON')
    const hogs = []
    for (let n = 0; n < 6; n++) hogs.push(await hog(r, 1_000_000))
    await until(() => hogs.filter((h) => h.closed).length >= 4)
    ok(hogs.filter((h) => !h.closed).length === 2 && hogs.find((h) => h.closed).frames().some((f) => f[0] === 8 && f[1].readUInt16BE(0) === 1013), 'six unfinished messages of 1 MB from one computer: those past its share are told "busy" and dropped')
    ok(await edits(person, 5, 200_000) && person.code === null, 'and someone at the same computer goes on typing')
    for (const h of hogs) h.s.destroy()
    ok(await until(() => r.budget.used === 0) && r.budget.unfinished === 0 && r.budget.leaving === 0, 'the memory count comes back to nothing')
    await stop(r)

    {
      // the pieces go straight to the connection: one byte a packet is slow to send
      const { WsConn, Budget } = await import('../server/local-sync/src/ws.mjs')
      const { EventEmitter } = await import('node:events')
      const conn = (message) => {
        const s = Object.assign(new EventEmitter(), { setNoDelay() {}, setTimeout() {}, destroy() {}, end() {}, write() {}, cork() {}, uncork() {}, pause() {}, resume() {} })
        const budget = new Budget(1e9)
        return { s, budget, c: new WsConn(s, { maxMessage: 4e6, maxBacklog: 1e6, stallMs: 1e4, budget, on: { message, close() {} } }) }
      }
      const body = Buffer.from(Array.from({ length: 300_000 }, (_, i) => 97 + (i * 7 + (i >> 9)) % 26))
      const frame = (b) => { const h = Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]); h.writeUInt32BE(b.length, 6); return Buffer.concat([h, b.map((x, i) => x ^ [1, 2, 3, 4][i & 3])]) }
      const bytes = frame(body)
      let got = []
      const { s, budget, c } = conn((m) => got.push(m))
      for (let i = 0; i < bytes.length - 1; i++) s.emit('data', Buffer.from(bytes.subarray(i, i + 1)))
      const held = c.chunks.reduce((n, b) => n + b.length, 0)
      ok(c.chunks.length < 200 && held === budget.unfinished, `a message of 300 KB, a byte at a time: ${c.chunks.length} pieces are kept, ${held} bytes, as many as are counted`)
      s.emit('data', bytes.subarray(-1))
      ok(got.length === 1 && got[0] === body.toString() && budget.used === 0, 'and it arrives whole')
      // pieces of every size, several messages one after another
      got = []
      const many = Array.from({ length: 60 }, (_, n) => body.subarray(n, n + 1 + (n * 7919) % 20_000))
      const all = Buffer.concat(many.map(frame))
      let seed = 9
      for (let at = 0; at < all.length;) { seed = (seed * 48271) % 2147483647; const n = seed % 3 ? 1 + seed % 60 : 1 + seed % 9000; s.emit('data', Buffer.from(all.subarray(at, at + n))); at += n }
      ok(got.length === 60 && many.every((m, i) => got[i] === m.toString()) && budget.used === 0, 'sixty messages in pieces of every size arrive as they were')
    }

    if (process.platform === 'linux') { // where every 127.x.x.x is this computer
      r = await start({ limits: { unfinishedPerAddress: 2_500_000, memory: 5_000_000 } })
      person = await join_(r.port, 'rPERSON')
      const many = []
      for (let n = 0; n < 9; n++) many.push(await hog(r, 1_100_000, `127.0.0.${10 + n}`))
      ok(await edits(person, 5, 200_000) && person.code === null, 'nine computers fill all of it together: the person who types stays, and is saved')
      ok(await until(() => many.filter((h) => h.closed).length >= 5) && r.budget.used <= 5_000_000, `the ones who hold the most go (${many.filter((h) => h.closed).length} of 9)`)
      for (const h of many) h.s.destroy()
      ok(await until(() => r.budget.used === 0), 'and the count is right again')
      await stop(r)
    }

    r = await start({ limits: { messageMs: 400, silenceMs: 1200 } })
    const drip = await hog(r, 50_000)
    person = await join_(r.port, 'rPERSON')
    const until2 = Date.now() + 3000
    while (!drip.closed && Date.now() < until2) { if (drip.s.writable) drip.s.write(Buffer.from([32])); person.send(op(1)); await sleep(60) }
    ok(drip.closed && person.code === null, 'a message sent one byte at a time has a deadline; short ones for as long as you like do not')
    await stop(r)
  }

  H('[disk] past the limit')
  {
    const limit = 3_000_000
    const r = await start({ limits: { disk: limit } })
    const c = await join_(r.port, 'rBIG'), other = await join_(r.port, 'rOTHER')
    const refusals = () => c.got.filter((f) => f.ctl === 'refused')
    const acks = () => c.got.filter((f) => f.ctl === 'ack').length
    for (let n = 1; n <= 12; n++) c.send(op(n, 500_000))
    await until(() => acks() + refusals().length === 12)
    ok(acks() === 5 && refusals().length === 7 && refusals().every((f) => f.code === 'storage-failed') && refusals()[0].k === 'f6', `one document, 6 MB of edits, a limit of 3 MB: ${acks()} are stored and the others refused by name (${refusals()[0]?.code})`)
    ok(r.store.roomBytes <= limit && c.code === null, `what is stored stays under it (${r.store.roomBytes}), and the connection stays up`)
    other.send(op(1, 700_000))
    ok((await other.find((f) => f.ctl === 'refused'))?.code === 'storage-failed', 'another document is told the same')
    ok((await http(r.port, `/b/rBIG/${'z'.repeat(24)}?tok=${TOK}`, { method: 'PUT', headers: { 'content-length': 700_000 }, body: Buffer.alloc(700_000) })).status === 503 && r.store.blobs.bytes === 0 && r.store.blobs.coming === 0, 'and so is a picture')
    c.send(op(13, 440_000)); await until(() => acks() === 6) // up to the edge
    ok(!r.store.fits(100_000), 'the edge is reached')
    // what the relay puts without expecting a refusal: all of the message is dropped
    const put = await r.roomFor('rOTHER').run(async (o) => { await o.state.storage.put('show:opn', 7); await o.state.storage.put('show:snap', 'x'.repeat(600_000)).catch(() => {}) }).catch((e) => e.code)
    ok(put === 'FULL' && await r.roomFor('rOTHER').storage.get('show:opn') === undefined, 'nothing else gets past it, whole or in part')
    c.send({ k: 'grow', snap: 1, q: 1, i: 'iv', d: 'x'.repeat(900_000) })
    ok((await c.find((f) => f.k === 'grow'))?.code === 'storage-failed', 'a snapshot larger than what it replaces is refused')
    const seen = r.store.roomBytes
    c.send({ k: 'snap', snap: 1, q: 6, i: 'iv', d: 'x'.repeat(900_000) })
    ok(await until(() => r.store.roomBytes < seen - 1_500_000), 'one that replaces six edits is stored, and makes space')
    const back = await join_(r.port, 'rBIG') // (the first one has used up what one connection may send)
    ok(back.got[0]?.snap === 1 && back.got.at(-1).q === 6, 'someone who opens it now gets the snapshot')
    back.send(op(14, 500_000))
    ok((await back.find((f) => f.ctl === 'ack' || f.ctl === 'refused'))?.q === 7, 'and edits are stored again')
    await stop(r)
    {
      const r = await start({ limits: { disk: 1_000_000, silenceMs: 1200 } })
      const all = await Promise.all(Array.from({ length: 5 }, (_, n) => join_(r.port, `rSMALL${n}`)))
      for (const c of all) for (let n = 0; n < 100; n++) c.send(op(n, 3900))
      const said = (ctl) => all.reduce((sum, c) => sum + c.got.filter((f) => f.ctl === ctl).length, 0)
      await until(() => said('ack') + said('refused') === 500)
      ok(r.store.roomBytes <= 1_050_000 && said('refused') > 200, `2 MB of small edits, a limit of 1 MB: ${said('ack')} are stored, ${said('refused')} refused, ${r.store.roomBytes} bytes are there`)
      r.store.limit = r.store.roomBytes // not a byte left
      all[0].send(op('tiny', 5))
      ok((await all[0].find((f) => f.k === 'ftiny'))?.code === 'storage-failed', 'and with nothing left, the smallest one too')
      const pic = await http(r.port, `/b/rSMALL0/${'z'.repeat(24)}?tok=${TOK}`, { method: 'PUT', headers: { 'content-length': 20_000 }, body: Buffer.alloc(20_000) })
      ok(pic.status === 503 && await r.roomFor('rSMALL0').storage.get('b:' + 'z'.repeat(24)) === undefined, `a refused picture leaves no note of itself either (${pic.status})`)
      await sleep(800)
      ok(all.every((c) => c.code === null), 'while it is full nobody is sent away')
      await r.roomFor('rSMALL4').run((o) => o.state.storage.deleteAll())
      ok(await until(() => all.every((c) => c.code === 1013), 3000), 'when there is space again, those who were refused are, so that they connect and send what is missing')
      await stop(r)
    }
    {
      const r = await start({ limits: { silenceMs: 1200 } })
      const c = await join_(r.port, 'rSNAP')
      c.send(op(1)); await c.find((f) => f.ctl === 'ack')
      r.store.limit = 1
      c.send({ k: 'fork', snap: 1, q: 1, i: 'iv', d: 'x'.repeat(5000) })
      ok((await c.find((f) => f.k === 'fork'))?.code === 'storage-failed', 'a refused snapshot is refused by name')
      await sleep(700)
      ok(c.code === null, 'and its sender stays connected while there is no space')
      r.store.limit = Infinity
      ok(await until(() => c.code === 1013, 3000), 'and is called back when there is: a snapshot may be all that carries what they wrote')
      await stop(r)
    }
    if (lan) {
      // one computer on the network, with rooms of its own, and the person who runs the server
      const r = await start({ lan: true, limits: { disk: 20_000_000, storedPerAddress: 2_000_000, silenceMs: 1200 } })
      const mine = await join_(r.port, 'rMINE')
      const theirs = await Promise.all(Array.from({ length: 4 }, (_, n) => join_(r.port, `rTHEIRS${n}`, { host: lan })))
      for (const c of theirs) for (let n = 0; n < 3; n++) c.send(op(n, 400_000))
      const said = (ctl) => theirs.reduce((sum, c) => sum + c.got.filter((f) => f.ctl === ctl).length, 0)
      await until(() => said('ack') + said('refused') === 12)
      ok(said('ack') === 4 && said('refused') === 8, `one computer adds 5 MB in four documents, and may add 2 MB a day: ${said('ack')} edits of 400 KB are stored, ${said('refused')} refused`)
      const pic = (host, room) => http(r.port, `/b/${room}/${'z'.repeat(24)}?tok=${TOK}`, { host, method: 'PUT', headers: { 'content-length': 600_000 }, body: Buffer.alloc(600_000) })
      ok((await pic(lan, 'rTHEIRS0')).status === 503 && r.store.blobs.bytes === 0, 'its pictures count too')
      for (let n = 0; n < 6; n++) mine.send(op(n, 400_000))
      await until(() => mine.got.filter((f) => f.ctl === 'ack').length === 6)
      ok(mine.got.filter((f) => f.ctl === 'ack').length === 6 && (await pic('127.0.0.1', 'rMINE')).status === 200, 'the person at the server still stores edits and pictures, and more than that')
      await sleep(800)
      ok(theirs.every((c) => c.code === null), 'and nobody is sent away over and over')
      await stop(r)
    }
    const full = await start({ limits: { disk: 1000 } })
    ok(statusPage(full.status(true)).html.includes('This server is full') && !(await join_(full.port, 'rNEW')).open, 'a full server says so on its page, and takes no new document')
    await stop(full)
  }

  H('[expiry] 30 idle days')
  {
    const dir = newDir()
    let r = await start({ dir })
    const key = 'p'.repeat(24)
    for (const room of ['rOLD', 'rNEW']) {
      const c = await join_(r.port, room); c.send(op(1)); await c.find((f) => f.ctl === 'ack')
      await http(r.port, `/b/${room}/${key}?tok=${TOK}`, { method: 'PUT', headers: { 'content-length': 4 }, body: 'data' })
    }
    const due = r.store.alarms().map((a) => Math.round((a[1] - Date.now()) / 86400e3))
    ok(due.length === 2 && due.every((d) => d === 30), `both rooms are kept for ${due[0]} days`)
    await stop(r)
    const age = () => {
      const db = new DatabaseSync(join(dir, 'rooms.sqlite'))
      const { id } = db.prepare("SELECT id FROM room WHERE name = 'rOLD'").get()
      db.prepare("UPDATE kv SET value = '1000' WHERE room = ? AND key = 'al:idle'").run(id)
      db.prepare('UPDATE room SET alarm = 1000 WHERE id = ?').run(id)
      db.close()
    }
    const pics = () => readdirSync(join(dir, 'pictures'), { recursive: true }).filter((x) => String(x).length > 60).length
    age()
    r = await start({ dir })
    await sleep(100)
    ok(r.store.rooms === 2, 'time ran out while it was off: the room is still there at the start')
    await join_(r.port, 'rOLD')
    ok(r.alarms.get('rOLD') > Date.now() + 29 * 86400e3, 'and opening the document gives it 30 more days')
    await stop(r)
    age()
    r = await start({ dir, limits: { overdueMs: 50 } })
    ok(await until(() => r.store.rooms === 1) && !r.store.has('rOLD'), 'nobody came: the room is gone')
    ok(pics() === 1 && r.store.has('rNEW'), 'with its picture, and the other room untouched')
    await stop(r)
  }

  H('[show] a restart in the middle of a show')
  {
    const dir = newDir()
    let r = await start({ dir })
    const c = await join_(r.port, 'rSHOW')
    await r.roomFor('rSHOW').run(async (o) => { await o.state.storage.put('show:live', 1); await o.state.storage.put('show:presenter', 'sid') })
    c.ws.close()
    await stop(r)
    r = await start({ dir })
    const grace = r.alarms.get('rSHOW') - Date.now()
    ok(grace > 50_000 && grace <= 60_000, `the presenter gets the relay’s usual minute to come back (${Math.round(grace / 1000)} s), then it ends`)
    await stop(r)
  }

  H('[pictures] the encrypted pictures')
  {
    const r = await start()
    const at = (k, tok = TOK) => `/b/rPIC/${k.repeat(24)}?tok=${tok}`
    // Over a kept connection, as a browser uploads. With `connection: close` a
    // refusal hangs up on a body still being sent, and the answer can be lost.
    const agent = new Agent({ keepAlive: true })
    const put = (path, body) => new Promise((res, rej) => {
      const q = request({ host: '127.0.0.1', port: r.port, path, method: 'PUT', agent, headers: { host: 'localhost', 'content-length': body.length } }, async (m) => {
        let text = ''
        for await (const d of m) text += d
        res({ status: m.statusCode, text })
      })
      q.on('error', rej).end(body)
    })
    const pic = Buffer.alloc(3_000_000, 7)
    ok((await put(at('a'), pic)).status === 403, 'no room, no upload')
    await join_(r.port, 'rPIC')
    ok((await put(at('a'), pic)).status === 200 && (await http(r.port, at('a'), { method: 'HEAD' })).text.includes('content-length: 3000000'), 'stored, and its size is known')
    const back = Buffer.from(await (await fetch(`http://127.0.0.1:${r.port}${at('a')}`)).arrayBuffer())
    ok(back.equals(pic), 'the same bytes come back')
    ok((await put(at('a'), pic)).text.includes('deduped') && r.store.blobs.bytes === pic.length, 'sending it again stores nothing')
    ok((await http(r.port, at('a', 'wrongtoken0123'))).status === 403, 'another token does not get it')
    ok((await http(r.port, at('A'))).status === 404, 'and an address in capitals is another picture')
    const s = net.connect(r.port, '127.0.0.1')
    s.write(`PUT ${at('b')} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000000\r\n\r\n`); s.write(Buffer.alloc(5000)); await sleep(80); s.destroy()
    await sleep(80)
    ok((await http(r.port, at('b'))).status === 404 && !readdirSync(join(r.store.dir, 'pictures'), { recursive: true }).some((f) => String(f).endsWith('.part')), 'an upload cut off half way leaves nothing')
    ok((await put(at('b'), pic)).status === 200, 'and can be sent again')
    const both = await Promise.all([put(at('c'), pic), put(at('c'), pic), put(at('c'), pic)])
    ok(both.every((x) => x.status === 200) && r.store.blobs.bytes === 3 * pic.length, 'three at once of one picture are one picture')
    ok((await http(r.port, at('d'), { method: 'PUT', headers: { 'content-length': 9_000_000 } })).status === 413, 'over 8 MB is refused before it is sent')
    agent.destroy()
    await stop(r)
    const q = await start({ limits: { requestsPerAddress: 20 } })
    await join_(q.port, 'rPIC')
    const ask = async (n, tok) => { const s = {}; for (let x = 0; x < n; x++) { const { status } = await http(q.port, at('e', tok), { method: 'HEAD' }); s[status] = (s[status] ?? 0) + 1 } return JSON.stringify(s) }
    const many = await ask(100)
    ok(many === '{"404":100}' && (await http(q.port, '/')).status === 200 && (await join_(q.port, 'rOTHER')).open, `a document asks for 100 pictures, five times what may be opened: all are answered (${many}), and so are the page and another document`)
    const guess = await ask(30, 'wrongtoken0123')
    ok(guess === '{"403":20,"429":10}', `without the document’s token only so many (${guess})`)
    await stop(q)
  }

  H('[quiet] what it prints')
  {
    const c = await join_(port, 'rSECRETROOM', { tok: 'secrettoken000001' })
    c.send(op(1)); await c.find((f) => f.ctl === 'ack')
    await http(port, `/b/rSECRETROOM/${'q'.repeat(24)}?tok=secrettoken000001`)
    await http(port, '/d/rSECRETROOM?tok=secrettoken000001')
    srv.p.kill('SIGINT')
    await until(() => srv.code !== null)
    ok(srv.code === 0 && c.code === 1001 && srv.out.includes('Stopping'), `Ctrl+C ends it cleanly and tells the documents (${srv.code}, ${c.code})`)
    ok(!/SECRETROOM|secrettoken|CRASH/.test(srv.out), 'no document and no token was printed')
  }

  H('[relay] and those rigs')
  for (const r of await Promise.all(relayRigs)) ok(r.good, `${r.rig} passes (${r.said})`)

  H('[relink] "Use this server with a document"')
  {
    const doc = { format: 'bento/slides', title: 'The "room": "wss://old.example/d/wABC" trick <b>', collab: { room: 'wss://old.example/d/wABC', key: 'K', on: true }, z: [1, 'ü'] }
    const body = JSON.stringify(doc).replace(/</g, '\\u003c')
    const page = (b) => `<html><script>var a="bento-doc"</script><script type="application/bento+json" id="bento-doc">${b}</script><p>"room":"wss://old.example/d/wABC"</p></html>`
    const r = relink(page(body), 'ws://localhost:8787')
    ok(r.html === page(body.replace('"room":"wss://old.example/d/wABC","key"', '"room":"ws://localhost:8787/d/wABC","key"')) && r.from === 'wss://old.example', 'the address changes and every other byte stays')
    ok(relink(r.html, 'ws://localhost:8787').problem === 'same', 'doing it twice says there is nothing to do')
    ok(relink(page(''), 'ws://x').problem === 'no-keys' && relink(page('{"format":"bento/enc"}'), 'ws://x').problem === 'password' && relink('<p>', 'ws://x').problem === 'not-bento' && relink(page('{"collab":{"room":"http://x/"}}'), 'ws://x').problem === 'odd', 'what it cannot do, it says')
  }
} catch (e) {
  ok(false, `the rig ran to its end (${e.stack})`)
} finally {
  for (const p of children) p.kill('SIGKILL')
  for (const r of opened) await r.stop().catch(() => {})
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
