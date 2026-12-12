// Trusted native-side transport over streams already provisioned by the host.
// No listener, endpoint discovery, browser network API, or identity selection.
import { TextDecoder } from 'node:util';
const frameCap = 16 * 1024 * 1024;
const validID = v => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);

export function createNativeExchange(input, output, { timeoutMs = 60000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw Error('invalid timeout');
  let stopped = false, pending;
  const header = Buffer.alloc(4);
  let headerUsed = 0, body, bodyUsed = 0;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (pending) { clearTimeout(pending.timer); pending.reject(Error('private channel unavailable')); pending = undefined; }
    body?.fill(0); body = undefined;
    input.destroy(); if (output !== input) output.destroy();
  };
  const consume = chunk => {
    if (stopped) return;
    if (!pending || !Buffer.isBuffer(chunk)) { stop(); return; }
    let offset = 0;
    if (headerUsed < 4) {
      const n = Math.min(4 - headerUsed, chunk.length);
      chunk.copy(header, headerUsed, 0, n); headerUsed += n; offset += n;
      if (headerUsed < 4) return;
      const length = header.readUInt32BE();
      if (!length || length > frameCap) { stop(); return; }
      body = Buffer.alloc(length);
    }
    const n = Math.min(body.length - bodyUsed, chunk.length - offset);
    chunk.copy(body, bodyUsed, offset, offset + n); bodyUsed += n; offset += n;
    if (bodyUsed < body.length) return;
    // No pipelined responses. Reject trailing bytes in the same chunk.
    if (offset !== chunk.length) { stop(); return; }
    let response;
    try {
      response = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (!response || typeof response !== 'object' || Array.isArray(response) || response.id !== pending.id ||
          (Object.hasOwn(response, 'result') === Object.hasOwn(response, 'error'))) throw Error('invalid response');
    } catch { stop(); return; }
    body.fill(0); body = undefined; bodyUsed = headerUsed = 0;
    const p = pending; pending = undefined; clearTimeout(p.timer); p.resolve(response);
  };
  input.on('data', consume);
  input.on('end', stop); input.on('error', stop); input.on('close', stop);
  output.on('error', stop); output.on('close', stop);
  function exchange(request) {
    if (stopped || pending) return Promise.reject(Error('private channel busy or closed'));
    if (!request || !validID(request.id) || typeof request.method !== 'string' || !request.params || typeof request.params !== 'object' || Array.isArray(request.params)) return Promise.reject(Error('invalid request'));
    let encoded;
    try { encoded = Buffer.from(JSON.stringify({ id: request.id, method: request.method, params: request.params })); }
    catch { return Promise.reject(Error('invalid request')); }
    if (!encoded.length || encoded.length > frameCap) { encoded.fill(0); return Promise.reject(Error('request exceeds frame limit')); }
    const frame = Buffer.allocUnsafe(4 + encoded.length);
    frame.writeUInt32BE(encoded.length); encoded.copy(frame, 4); encoded.fill(0);
    return new Promise((resolve, reject) => {
      pending = { id: request.id, resolve, reject, timer: setTimeout(stop, timeoutMs) };
      try { output.write(frame, error => { frame.fill(0); if (error) stop(); }); }
      catch { frame.fill(0); stop(); }
    });
  }
  return Object.freeze({ exchange, close: stop });
}
