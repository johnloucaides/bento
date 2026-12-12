import type { GraphicalExchange } from './protected-graphical-scope'

// Chrome API is injected by the installed extension page. The host still
// authenticates the peer and authorizes every operation independently.
export interface NativePort {
  postMessage(message: unknown): void
  disconnect(): void
  onMessage: { addListener(fn: (message: unknown) => void): void }
  onDisconnect: { addListener(fn: () => void): void }
}
const cap = 1024 * 1024 - 4096
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
export function chromiumPortExchange(port: NativePort, lost: () => void, timeoutMs = 25000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw Error('invalid timeout')
  let closed = false
  let pending: { id: string; resolve: (value: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined
  function close() {
    if (closed) return
    closed = true
    const p = pending; pending = undefined
    if (p) { clearTimeout(p.timer); p.reject(Error('native channel unavailable')) }
    try { port.disconnect() } catch { /* already disconnected */ }
    lost()
  }
  port.onDisconnect.addListener(close)
  port.onMessage.addListener(value => {
    if (closed) return
    const p = pending
    try {
      if (!p || !value || typeof value !== 'object' || Array.isArray(value) || !('id' in value) || value.id !== p.id ||
          Object.hasOwn(value, 'result') === Object.hasOwn(value, 'error') || bytes(value) > cap) throw Error('invalid native reply')
      pending = undefined; clearTimeout(p.timer); p.resolve(value)
    } catch { close() }
  })
  const exchange: GraphicalExchange = q => {
    if (closed || pending || !q || !/^[a-f0-9]{32}$/.test(q.id)) return Promise.reject(Error('native channel unavailable'))
    try { if (bytes(q) > 512 * 1024) throw Error('oversize') } catch { return Promise.reject(Error('invalid native request')) }
    return new Promise((resolve, reject) => {
      pending = { id:q.id, resolve, reject, timer:setTimeout(close,timeoutMs) }
      try { port.postMessage(q) } catch { close() }
    })
  }
  return { exchange, close }
}
