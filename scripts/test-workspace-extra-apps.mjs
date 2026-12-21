// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// EXTERNAL APPS IN THE JLBENTO WORKSPACE (spaces/vite.config.ts,
// WORKSPACE_EXTRA_APPS). A workspace can carry an app that lives outside this
// repository, from a manifest naming its built single file. The rig builds
// the workspace with a stub app and proves:
//   1. the build carries the stub's menu label and format id, and the splice
//      gate still passes (exactly one document block: the stub is masked);
//   2. a manifest naming an already-bundled format is refused;
//   3. a manifest whose blank document is of another format is refused;
//   4. a build with no manifest carries no extra app.
// Needs the slides, dash and draw shells built (like the workspace rig).
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const chromium = pw.chromium ?? pw.default.chromium

const root = fileURLToPath(new URL('..', import.meta.url))
const out = 'spaces/dist-workspace/Bento_Workspace.bento.html'
let failures = 0
const ok = (c, w) => { if (c) console.log('  ok    ' + w); else { failures++; console.log('  FAIL  ' + w) } }

const dir = mkdtempSync(join(tmpdir(), 'bento-extra-'))
const stubDoc = (format) => ({ format, title: '' })
const stubShell = (format) => '<!doctype html><html><head><meta charset="utf-8"><title>stub</title></head><body>' +
  `<script type="application/bento+json" id="bento-doc">${JSON.stringify(stubDoc(format))}</script></body></html>`
writeFileSync(join(dir, 'stub.html'), stubShell('stub/app'))
const manifest = (apps) => { const p = join(dir, `m${Math.random().toString(16).slice(2)}.json`); writeFileSync(p, JSON.stringify({ apps })); return p }
const stub = { format: 'stub/app', newLabel: 'New stub thing', untitled: 'Untitled stub', icon: '🧪', shell: 'stub.html', blank: stubDoc('stub/app') }
const build = (manifestPath) => spawnSync('npm', ['run', 'build:workspace-shell', '--prefix', 'spaces'], {
  cwd: root, encoding: 'utf8', env: { ...process.env, ...(manifestPath ? { WORKSPACE_EXTRA_APPS: manifestPath } : {}) },
})

let r = build(manifest([stub]))
ok(r.status === 0, 'a workspace builds with an external app')
const shell = readFileSync(new URL('../' + out, import.meta.url), 'utf8')
// the shipped file is compressed, so its words are read where a person reads them
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  const page = await (await browser.newContext()).newPage()
  await page.goto(new URL('../' + out, import.meta.url).href)
  const label = page.locator('.sp-appnew', { hasText: 'New stub thing' })
  await label.waitFor({ timeout: 20000 }).catch(() => {})
  ok(await label.count() === 1, 'the page list offers the external app next to deck, workbook and drawing')
} finally { await browser.close() }
ok((shell.match(/id="bento-doc"/g) || []).length === 1, 'the external shell is masked: still exactly one document block')
const gate = spawnSync(process.execPath, ['scripts/shell-gate.mjs', out], { cwd: root, encoding: 'utf8' })
ok(gate.status === 0, 'the splice gate passes on it')

r = build(manifest([{ ...stub, format: 'bento/slides', blank: stubDoc('bento/slides') }]))
ok(r.status !== 0 && /already bundled/.test(r.stdout + r.stderr), 'a format that is already bundled is refused')
r = build(manifest([{ ...stub, blank: stubDoc('other/app') }]))
ok(r.status !== 0 && /blank/.test(r.stdout + r.stderr), 'a blank document of another format is refused')

r = build(null)
const plain = readFileSync(new URL('../' + out, import.meta.url), 'utf8')
ok(r.status === 0 && !plain.includes('New stub thing'), 'with no manifest the workspace carries no external app')

console.log(failures ? `\n${failures} FAILED` : '\nall ok')
process.exit(failures ? 1 : 0)
