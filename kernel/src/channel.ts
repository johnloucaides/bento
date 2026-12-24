// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// jlbento's OWN release channel. A shipped file asks it for updates (kernel
// update.ts), and slides also reads its language packs from it (packs.ts).
//
// Each app is published on its own Render static site, and its release lives
// under /releases/<app>/ there: the signed shell and its manifest, staged by
// scripts/jlbento-release.mjs into <app>/public/releases/<app>/ so every
// Render build serves them as they were signed.
//
// RELEASE_KEY_JWK is the PUBLIC half of the jlbento signing key, a P-384 key
// (signatures are ECDSA P-384 / SHA-384, update.ts releaseAlgorithm). The
// private half stays offline with the maintainer, made by
// `node scripts/keygen.mjs`.
// Every app passes this key to configureApp, so a jlbento file accepts only a
// manifest signed with it, never one signed for upstream bento.page, which
// would turn the file into upstream's app and drop this fork's changes.
// Rotating it orphans every file already shipped: guard the private key.

export type ChannelApp = 'slides' | 'dash' | 'spaces' | 'draw' | 'type' | 'workspace'

/** The site each app is served from, and where its releases live. */
export const RELEASE_ORIGINS: Readonly<Record<ChannelApp, string>> = Object.freeze({
  slides: 'https://jlbento.onrender.com',
  dash: 'https://jlbento-dash.onrender.com',
  spaces: 'https://jlbento-spaces.onrender.com',
  draw: 'https://jlbento-draw.onrender.com',
  type: 'https://jlbento-type.onrender.com',
  // spaces with slides, dash and draw inside it (spaces/src/workspace.ts)
  workspace: 'https://jlbento-workspace.onrender.com',
})

/** The directory an app's release is published in, with no trailing slash. */
export const releaseChannel = (app: ChannelApp): string => `${RELEASE_ORIGINS[app]}/releases/${app}`

/** The host an app's updates come from: what its About dialog names. */
export const releaseHost = (app: ChannelApp): string => new URL(RELEASE_ORIGINS[app]).host

/** The signed update manifest a shipped file of `app` asks for. */
export const releaseManifestUrl = (app: ChannelApp): string => `${releaseChannel(app)}/manifest.json`

/**
 * The sync server a NEW document starts with: none. jlbento runs no relay, so a
 * new document connects to nothing until a person enters the address of a
 * server they or someone they trust runs (sync/server.ts). Documents that
 * already name a server keep it. When jlbento has a server of its own, this is
 * the one line to change.
 */
export const SYNC_HOST = ''

export const RELEASE_KEY_JWK = {
  kty: 'EC',
  crv: 'P-384',
  x: 'AxfKPePARpYJvHhUR8qx2NQnMJDaRsD9OsIx-vGySIkPceyU6nG6VV84SlpBo2do',
  y: 'ORYaTB0V_SExBV53ppUCDXzhi7XDAtAcZKjbII2x3MMfy0aAPCdtZVuojiLVuLiF',
} as const
