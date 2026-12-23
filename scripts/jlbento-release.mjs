#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Cut a jlbento release of ONE app, signed with YOUR offline key, ready for
// its Render site to serve:
//
//   node scripts/jlbento-release.mjs <slides|dash|spaces|draw|type|workspace> [--key ~/.bento/release-key.json] [--notes "What changed"]
//
// What it does:
//   1. builds the app's single-file shell (npm run build:single in its folder)
//   2. checks the shell against the splice contract (scripts/shell-gate.mjs)
//   3. copies it to <app>/public/releases/<app>/ and signs manifest.json there
//      (for slides, also the language packs and their signed index)
//   4. verifies the manifest against the PUBLIC key in kernel/src/channel.ts,
//      so a release signed with the wrong key is caught here, not by users
//   5. for slides, regenerates schema/slides.json and its version-pinned twin
//      (scripts/build-schema.mjs), which CI requires to match the version
//
// Then commit <app>/public/releases/ (and, for slides, schema/) and push.
// Render copies public/ into the site as-is, so files downloaded from it can find and verify the update at
// https://<site>/releases/<app>/manifest.json (kernel/src/channel.ts).
//
// BUMP THE VERSION FIRST. A shipped file is offered an update only when the
// manifest's version is strictly newer than its own, so this refuses to sign a
// version that is not newer than the release already staged. The version is
// <app>/package.json's.
//
// The private key never leaves your machine: it is read from --key (default
// ~/.bento/release-key.json, made by `node scripts/keygen.mjs`) and nothing
// here writes it anywhere.

import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gateShell } from './shell-gate.mjs'
import { verifyEnvelope } from './sign-payload.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const name = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'))
// The apps on the jlbento channel. Kept here rather than read from
// scripts/apps.mjs, which lists upstream's released apps and has no draw.
// appId must match each app's configureApp({ appId }): a shell refuses a
// manifest signed for another app.
const CHANNEL = {
  slides: { appId: 'bento-slides', dir: 'slides', shell: 'Bento_Slides.bento.html', label: 'bento/slides', packs: true, schema: true },
  dash: { appId: 'bento-dash', dir: 'dash', shell: 'Bento_Dash.bento.html', label: 'bento/dash' },
  spaces: { appId: 'bento-spaces', dir: 'spaces', shell: 'Bento_Spaces.bento.html', label: 'bento/spaces' },
  draw: { appId: 'bento-draw', dir: 'draw', shell: 'Bento_Draw.bento.html', label: 'bento/draw' },
  type: { appId: 'bento-type', dir: 'type', shell: 'Bento_Type.bento.html', label: 'bento/type' },
  // spaces with slides, dash and draw inside (docs/jlbento-workspace.md): its
  // own build, folder and release, at spaces' package.json version
  workspace: { appId: 'bento-workspace', dir: 'spaces', shell: 'Bento_Workspace.bento.html', label: 'jlbento workspace', build: 'build:workspace', dist: 'dist-workspace', publicDir: 'public-workspace' },
}
const CHANNEL_APPS = Object.keys(CHANNEL)
if (!name || !CHANNEL_APPS.includes(name)) {
  console.error(`usage: node scripts/jlbento-release.mjs <${CHANNEL_APPS.join('|')}> [--key K] [--notes N]`)
  process.exit(1)
}
const app = CHANNEL[name]
const key = opt('key')
const notes = opt('notes') ?? ''

// The channel and the public key, read from the source the shell is built
// from, so the URL signed into the manifest is the one the shell asks.
const channelSrc = readFileSync(join(root, 'kernel/src/channel.ts'), 'utf8')
const origin = new RegExp(`\\b${name}: '([^']+)'`).exec(channelSrc)?.[1]
if (!origin) throw new Error(`no site for ${name} in kernel/src/channel.ts RELEASE_ORIGINS`)
const keyBlock = /export const RELEASE_KEY_JWK = \{([\s\S]*?)\} as const/.exec(channelSrc)?.[1] ?? ''
const publicJwk = Object.fromEntries([...keyBlock.matchAll(/(\w+):\s*'([^']*)'/g)].map((m) => [m[1], m[2]]))
if (publicJwk.kty !== 'EC' || !publicJwk.x || publicJwk.x.startsWith('REPLACE')) {
  console.error('kernel/src/channel.ts has no public key yet: run `node scripts/keygen.mjs`, put the printed x and y in RELEASE_KEY_JWK, and commit that first.')
  process.exit(1)
}

const appDir = join(root, app.dir)
const version = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version
const publicDir = app.publicDir ?? 'public'
const out = join(appDir, publicDir, 'releases', name)
const manifestPath = join(out, 'manifest.json')

const newer = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d > 0
  }
  return false
}
if (existsSync(manifestPath)) {
  const staged = JSON.parse(JSON.parse(readFileSync(manifestPath, 'utf8')).payload).version
  if (!newer(version, staged)) {
    console.error(`${name} ${version} is not newer than the staged release ${staged}: bump ${app.dir}/package.json first.`)
    process.exit(1)
  }
}

console.log(`• building ${app.label} ${version}`)
execFileSync('npm', ['run', app.build ?? 'build:single'], { cwd: appDir, stdio: 'inherit' })
const built = join(appDir, app.dist ?? 'dist-single', app.shell)
gateShell(built)

// STAGED APART until it verifies. Everything is built and signed in a
// temporary folder, and the release folder is replaced only once the whole
// set verifies. A failed run (no key, the wrong key, a build error) leaves the
// staged release exactly as it was, so it keeps working and the run can be
// retried at the same version.
const stage = mkdtempSync(join(tmpdir(), `jlbento-${name}-`))
try {
  const shell = join(stage, app.shell)
  copyFileSync(built, shell)
  const signArgs = [
    join(root, 'scripts/sign-release.mjs'), shell,
    '--app', app.appId,
    '--version', version,
    '--url', `${origin}/releases/${name}/${app.shell}`,
    '--out', join(stage, 'manifest.json'),
  ]
  if (notes) signArgs.push('--notes', notes)
  if (key) signArgs.push('--key', key)
  execFileSync('node', signArgs, { stdio: 'inherit' })

  if (app.packs) {
    const packsOut = join(stage, 'packs')
    execFileSync('node', [join(root, 'scripts/build-i18n.mjs'), '--packs', packsOut], { stdio: 'inherit' })
    const packArgs = [join(root, 'scripts/sign-packs.mjs'), packsOut, '--out', join(stage, 'packs.json'), '--version', version]
    if (key) packArgs.push('--key', key)
    execFileSync('node', packArgs, { stdio: 'inherit' })
  }

  for (const f of ['manifest.json', ...(app.packs ? ['packs.json'] : [])]) {
    try {
      verifyEnvelope(readFileSync(join(stage, f), 'utf8'), publicJwk)
    } catch (e) {
      throw new Error(`${f} does not verify against RELEASE_KEY_JWK in kernel/src/channel.ts (${e.message}): was it signed with another key?`)
    }
  }

  rmSync(out, { recursive: true, force: true })
  mkdirSync(dirname(out), { recursive: true })
  cpSync(stage, out, { recursive: true })
} catch (e) {
  console.error(`\n✗ ${e.message ?? e}\n  The staged release in ${app.dir}/${publicDir}/releases/${name}/ is unchanged.`)
  process.exitCode = 1
} finally {
  rmSync(stage, { recursive: true, force: true })
}
if (process.exitCode) process.exit()

// Slides' JSON Schema is stamped with its version, and CI (build-schema.mjs
// --check, test-slides-schema) fails a version bump that leaves it behind.
// Regenerated only after the release staged, so a failed run changes nothing.
if (app.schema) {
  console.log('• regenerating schema/slides.json for ' + version)
  try {
    execFileSync('node', [join(root, 'scripts/build-schema.mjs')], { stdio: 'inherit' })
  } catch {
    console.error(`\n✗ the release is staged, but schema/slides.json was not regenerated: run node scripts/build-schema.mjs before committing.`)
    process.exit(1)
  }
}
const toCommit = `${app.dir}/${publicDir}/releases/${name}/` + (app.schema ? ' and schema/' : '')
console.log(`\n✓ ${app.label} ${version} staged in ${app.dir}/${publicDir}/releases/${name}/`)
console.log(`  Commit ${toCommit} and push; once Render deploys, files ask ${origin}/releases/${name}/manifest.json`)
