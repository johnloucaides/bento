// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Pure decoder for the canonical Snapshot envelope produced by
// planRecoveryChunks. No host I/O, capability or production activation.
// Keep Snapshot.json as a string for existing restore callers, without
// assembling the entire UTF-8 buffer or the outer escaped JSON string.
import { RECOVERY_CHUNK_BYTES, RECOVERY_MAX_BYTES, RECOVERY_MAX_CHUNKS } from './recovery-chunks.ts'

const HEADER_LIMIT = 256 * 1024
const MARKER = ',"json":"'
type Header = { docId: string; at: number; title: string }
export type EnvelopeFailure = 'unsupported' | 'invalid' | 'limit'
export type EnvelopeResult = { kind: 'snapshot'; snapshot: Header & { json: string } } |
  { kind: EnvelopeFailure }

/** One-shot incremental decoder. The caller must separately authenticate
 * the host, pin the generation and verify all expected chunk sizes before
 * accepting finish(). A noncanonical legacy envelope is unsupported, not
 * authorization to read another store. No partial snapshot is returned. */
export class RecoveryEnvelopeDecoder {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  private headerText = ''
  private header: Header | null = null
  private pieces: string[] = []
  private carry = ''
  private closed = false
  private tail = ''
  private bytes = 0
  private chunks = 0
  private failure: EnvelopeFailure | null = null
  private finished = false

  private fail(reason: EnvelopeFailure): false {
    this.failure ??= reason
    this.headerText = this.carry = this.tail = ''
    this.header = null
    this.pieces = []
    return false
  }

  push(bytes: Uint8Array): boolean {
    if (this.finished || this.failure) return false
    if (!(bytes instanceof Uint8Array)) return this.fail('invalid')
    if (bytes.byteLength > RECOVERY_CHUNK_BYTES ||
        ++this.chunks > RECOVERY_MAX_CHUNKS ||
        (this.bytes += bytes.byteLength) > RECOVERY_MAX_BYTES) return this.fail('limit')
    try { return this.consume(this.decoder.decode(bytes, { stream: true })) }
    catch { return this.fail('invalid') }
  }

  private consume(text: string): boolean {
    if (!this.header) {
      const joined = this.headerText + text
      const end = joined.indexOf(MARKER)
      if (end < 0) {
        if (joined.length > HEADER_LIMIT + MARKER.length) return this.fail('unsupported')
        this.headerText = joined
        return true
      }
      if (end > HEADER_LIMIT) return this.fail('unsupported')
      const prefix = joined.slice(0, end)
      let parsed: Header
      try { parsed = JSON.parse(prefix + '}') }
      catch { return this.fail('unsupported') }
      if (!parsed || typeof parsed.docId !== 'string' ||
          typeof parsed.title !== 'string' || !Number.isFinite(parsed.at))
        return this.fail('unsupported')
      const header = { docId: parsed.docId, at: parsed.at, title: parsed.title }
      // Exact canonical prefix: no duplicate, reordered or extra fields.
      if (JSON.stringify(header).slice(0, -1) !== prefix) return this.fail('unsupported')
      this.header = header
      this.headerText = ''
      text = joined.slice(end + MARKER.length)
    }
    if (this.closed) return this.consumeTail(text)

    const body = this.carry + text
    this.carry = ''
    // Skip complete escapes, including Unicode escapes, before looking for
    // the closing quote. Keep at most five characters of a split escape.
    // Ordinary asset text passes through as bounded slices; only escaped
    // segments need JSON.parse, never the full outer envelope.
    const special = /["\\\x00-\x1f]/g
    for (let match: RegExpExecArray | null; (match = special.exec(body));) {
      const i = match.index
      if (match[0] === '"') {
        this.emit(body.slice(0, i))
        this.closed = true
        return this.consumeTail(body.slice(i + 1))
      }
      if (match[0] !== '\\') return this.fail('invalid')
      const n = body[i + 1] === 'u' ? 6 : 2
      if (i + n > body.length) {
        this.emit(body.slice(0, i))
        this.carry = body.slice(i)
        return true
      }
      special.lastIndex = i + n
    }
    this.emit(body)
    return true
  }

  private emit(segment: string): void {
    if (!segment.length) return
    this.pieces.push(segment.includes('\\') ? JSON.parse('"' + segment + '"') : segment)
  }

  private consumeTail(text: string): boolean {
    this.tail += text
    return (this.tail === '' || this.tail === '}') || this.fail('invalid')
  }

  finish(): EnvelopeResult {
    if (this.finished) return { kind: 'invalid' }
    this.finished = true
    if (!this.failure) {
      try {
        if (this.consume(this.decoder.decode()) &&
            (!this.header || !this.closed || this.tail !== '}' || this.carry))
          this.fail(this.header ? 'invalid' : 'unsupported')
      } catch { this.fail('invalid') }
    }
    if (this.failure) return { kind: this.failure }
    if (!this.header) return { kind: 'invalid' }
    const snapshot = { ...this.header, json: this.pieces.join('') }
    this.header = null
    this.pieces = []
    this.headerText = this.carry = this.tail = ''
    return { kind: 'snapshot', snapshot }
  }
}
