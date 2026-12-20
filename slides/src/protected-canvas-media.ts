// Narrow, bounded raster profile. Do not pass author-controlled URLs or SVG
// to a browser resource sink. Host isolation is still mandatory.
export const MAX_PNG_URI = 4 * 1024 * 1024
const prefix = 'data:image/png;base64,'
export function embeddedPNG(assets: Record<string, string> | undefined, src: unknown): string | null {
  if (typeof src !== 'string') return null
  let value: unknown = src
  if (src.startsWith('asset:')) {
    const key = src.slice(6)
    if (!assets || !key || key.length > 512 || !Object.hasOwn(assets, key)) return null
    value = assets[key]
  }
  if (typeof value !== 'string' || value.length > MAX_PNG_URI || !value.startsWith(prefix)) return null
  const encoded = value.slice(prefix.length)
  if (encoded.length < 44 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null
  // Decode only the header; the browser decodes the bounded PNG. This is
  // not a full image validator, and malformed images may fail to display.
  let h: string
  try { h = atob(encoded.slice(0, 44)) } catch { return null }
  if (h.length < 33 || h.slice(0, 8) !== '\x89PNG\r\n\x1a\n' || h.slice(8, 16) !== '\x00\x00\x00\x0dIHDR') return null
  const u32 = (i: number) => h.charCodeAt(i) * 16777216 + h.charCodeAt(i+1) * 65536 + h.charCodeAt(i+2) * 256 + h.charCodeAt(i+3)
  const w = u32(16), height = u32(20)
  if (!w || !height || w > 4096 || height > 4096 || w * height > 8388608 || h.charCodeAt(26) !== 0 || h.charCodeAt(27) !== 0 || h.charCodeAt(28) > 1) return null
  return value
}
