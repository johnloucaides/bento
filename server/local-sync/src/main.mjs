// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// `node bento-sync-server-v….mjs`: read the few options, start, say the
// addresses in plain words, stop cleanly.

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/* global __VERSION__ */
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : 'dev'
const DEFAULT_PORT = 8787

const HELP = `bento sync server ${VERSION}

  node ${fileURLToPath(import.meta.url).split(/[\\/]/).pop()} [options]

  --lan                 let people on the same network use it (default: only this computer)
  --port <number>       the port to use (default: ${DEFAULT_PORT}). Documents remember it, so keep it.
  --data <folder>       where to keep the data (default: bento-sync-data, beside this file)
  --allow-site <https://...>   let documents opened from that website use it
  --version, --help
`

const die = (text) => { console.error('\n' + text + '\n'); process.exit(1) }

function options(argv) {
  const o = { lan: false, port: DEFAULT_PORT, dir: join(dirname(fileURLToPath(import.meta.url)), 'bento-sync-data'), origins: [] }
  const args = argv.flatMap((a) => /^--[a-z-]+=/.test(a) ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a])
  while (args.length) {
    const a = args.shift()
    const value = () => { const v = args.shift(); if (v === undefined || v.startsWith('--')) die(`${a} needs a value. Try --help.`); return v }
    if (a === '--lan') o.lan = true
    else if (a === '--port') {
      o.port = Number(value())
      if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) die('--port needs a number from 1 to 65535.')
    } else if (a === '--data') o.dir = resolve(value())
    else if (a === '--allow-site') {
      const v = value()
      try { const u = new URL(v); if (!/^https?:$/.test(u.protocol)) throw 0; o.origins.push(u.origin) } catch { die(`--allow-site needs a web address such as https://example.com, not "${v}".`) }
    } else if (a === '--version' || a === '-v') { console.log(VERSION); process.exit(0) } else if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0) } else die(`"${a}" is not an option of this program.\n\n${HELP}`)
  }
  return o
}

async function main() {
  const o = options(process.argv.slice(2))
  const [major, minor] = process.versions.node.split('.').map(Number)
  // node:sqlite came without a flag in 22.13 and in 23.4
  if (major < 22 || (major === 22 && minor < 13) || (major === 23 && minor < 4)) {
    die(`This needs Node 22.13 or newer. You have ${process.versions.node}.\nGet the newest "LTS" from https://nodejs.org and start this again.`)
  }
  // Node 22 calls its built-in SQLite "experimental" in a warning on every start.
  // That one line would worry the person reading; every other warning is kept.
  const emit = process.emitWarning
  process.emitWarning = function (w, ...rest) { if (!/SQLite/.test(String(w?.message ?? w))) emit.call(process, w, ...rest) }

  const { LocalRelay } = await import('./host.mjs')
  let relay
  try {
    relay = await new LocalRelay({ ...o, version: VERSION, log: (line) => console.error(line) }).start()
  } catch (e) {
    if (e.code === 'EADDRINUSE') die(`Port ${o.port} is already in use. Most likely this server is already running: look at http://localhost:${o.port}/\nTo use another port, add for example --port ${o.port === 65535 ? 8788 : o.port + 1}. Documents remember the port, so ones made before will need it to stay ${o.port}.`)
    if (e.code === 'EACCES' && e.syscall === 'listen') die(`This computer does not allow programs to use port ${o.port}. Use a number over 1024, for example --port ${DEFAULT_PORT}.`)
    if (e.code === 'IN_USE') die(`It is already running: another window has the data folder open.\n  ${o.dir}\nIts page is at http://localhost:${o.port}/ unless it was started with another port.\nTo restart it, stop that one first (Ctrl+C in its window).`)
    if (e.code === 'NEWER') die(`The data folder was made by a newer version of this program:\n  ${o.dir}\nUse that version, or give this one its own folder with --data.`)
    if (['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EEXIST'].includes(e.code)) die(`The data folder could not be made or opened (${e.code}):\n  ${o.dir}\nChoose another place with --data <folder>.`)
    die(`It could not start: ${e.message}\nThe data folder is ${o.dir}\nNothing in it was deleted.`)
  }

  const { here, lan, name } = relay.addresses()
  const out = ['', `bento sync server ${VERSION} is running.`, '']
  if (o.lan) {
    if (lan.length) {
      out.push('People on this network use this address in their documents:', '', `    ${lan[0]}`, '')
      if (lan.length > 1) out.push('If that one does not work, this computer also has:', '', ...lan.slice(1).map((a) => `    ${a}`), '')
      if (name) out.push('This one keeps working when the numbers change, on most networks:', '', `    ${name}`, '')
    } else out.push('This computer is not on a network right now, so nobody else can reach it.', '')
    out.push('Anyone on this network can connect. They can open only documents they have a copy of.', '')
  } else {
    out.push('Address for documents on this computer:', '', `    ${here}`, '', 'Only this computer can use it. To let people on the same network in, add --lan.', '')
  }
  out.push(`To use it with a document, open  http://localhost:${relay.port}/`, `Data is kept in                  ${o.dir}`, '', 'Leave this window open. To stop, press Ctrl+C.', '')
  console.log(out.join('\n'))

  let ending = false
  const end = () => {
    if (ending) return
    ending = true
    console.log('\nStopping. Documents keep working and reconnect when this is started again.')
    relay.stop().then(() => process.exit(0), () => process.exit(1))
  }
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(s, end) } catch { /* not on this system */ } }
}

main()
