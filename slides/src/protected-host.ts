// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The protected page's side of the Forge host transport (bento.tdf A0):
// the capability in the URL fragment and the HostExchange over the shim's
// same-origin RPC endpoint. Protected entry only.
import { netFetch } from '../../kernel/src/net.ts'
import { HOST_RPC_PATH } from './protected-lockdown'
import type { HostExchange } from './protected-channel'

/** 64 hex characters: the host shim's per-launch capability. */
const CAPABILITY = /^#cap=([0-9a-fA-F]{64})$/

/**
 * Read the capability from `#cap=<token>` and remove the fragment from the
 * address bar and the session history entry AT ONCE, whatever it held, so it
 * is not left behind in history, a bookmark or a copied URL. Returns null
 * when the fragment is missing or malformed: the caller then shows a fatal
 * error and does nothing else.
 */
export function takeCapability(loc: Pick<Location, 'hash' | 'pathname' | 'search'>, hist: Pick<History, 'replaceState'>): string | null {
  const hash = loc.hash
  if (hash) hist.replaceState(null, '', loc.pathname + loc.search)
  const m = CAPABILITY.exec(hash)
  return m ? m[1] : null
}

/**
 * The HostExchange protected-channel.ts's scoped RPC expects: one POST per
 * request to the shim's endpoint, the capability in a header, the JSON reply
 * `{id, result}` or `{id, error}` as the body. Anything but a 200 is an error.
 * Through kernel net.ts like every request this app makes.
 */
export function hostExchange(token: string): HostExchange {
  return async (request) => {
    const res = await netFetch(HOST_RPC_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bento-Capability': token },
      body: JSON.stringify(request),
      cache: 'no-store',
      credentials: 'omit',
      // never follow a redirect off the endpoint (CSP keeps it same-origin anyway)
      redirect: 'error',
    })
    if (res.status !== 200) throw new Error(`host request failed (HTTP ${res.status})`)
    return await res.json() as unknown
  }
}
