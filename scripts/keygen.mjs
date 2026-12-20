#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// One-time: generate the Bento release signing keypair (ECDSA).
//
//   node scripts/keygen.mjs [key-file] [--curve P-384|P-256]
//
// jlbento signs with P-384 (the default here); P-256 is upstream's platform
// curve. Signatures use the hash that goes with the curve: SHA-384 for P-384,
// SHA-256 for P-256 (kernel/src/update.ts releaseAlgorithm).
//
// The PRIVATE key is written to ~/.bento/release-key.json (chmod 600) —
// it must never enter the repository or any CI secret store; releases are
// signed locally with scripts/sign-release.mjs. The PUBLIC key is printed
// for embedding in kernel/src/channel.ts (RELEASE_KEY_JWK). Every shipped
// Bento file verifies update manifests against that embedded public key,
// so a compromised release host cannot push code without this private key.

import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'

const args = process.argv.slice(2)
const ci = args.indexOf('--curve')
const curve = ci >= 0 ? args[ci + 1] : 'P-384'
if (curve !== 'P-384' && curve !== 'P-256') {
  console.error(`--curve must be P-384 or P-256, not ${curve}`)
  process.exit(1)
}
const keyPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--curve') ?? join(homedir(), '.bento', 'release-key.json')
if (existsSync(keyPath)) {
  console.error(`Refusing to overwrite existing key at ${keyPath}`)
  console.error('If you really mean to rotate keys, move the old file away first —')
  console.error('files already shipped only trust the OLD public key.')
  process.exit(1)
}

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: curve })
const priv = privateKey.export({ format: 'jwk' })
const pub = publicKey.export({ format: 'jwk' })

mkdirSync(dirname(keyPath), { recursive: true })
writeFileSync(keyPath, JSON.stringify({ kind: 'bento-release-key', private: priv, public: pub }, null, 2) + '\n')
chmodSync(keyPath, 0o600)

console.log(`Private key written to ${keyPath} (keep offline, never commit).`)
console.log('\nPut this public key in RELEASE_KEY_JWK in kernel/src/channel.ts:\n')
console.log(JSON.stringify(pub, null, 2))
