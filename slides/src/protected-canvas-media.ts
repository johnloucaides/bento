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

// Sample-only PNG profile. Bound compressed bytes and decoded dimensions;
// require complete, checksummed chunks, no animation or compressed metadata.
// This is structural validation, not a replacement for a raster decoder.
export const SAMPLE_PNG_BYTES=256*1024
export const SAMPLE_IMAGES_PER_SLIDE=4
export const SAMPLE_PNG_URI=22+Math.ceil(SAMPLE_PNG_BYTES/3)*4
const samplePrefix='data:image/png;base64,'
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0})
export function samplePNGSize(src:unknown):{width:number;height:number}|null{
 if(typeof src!=='string'||src.length>SAMPLE_PNG_URI||!src.startsWith(samplePrefix))return null
 const encoded=src.slice(samplePrefix.length)
 if(!encoded||encoded.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return null
 let raw:string;try{raw=atob(encoded)}catch{return null}
 if(raw.length<57||raw.length>SAMPLE_PNG_BYTES||btoa(raw)!==encoded||raw.slice(0,8)!=='\x89PNG\r\n\x1a\n')return null
 const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0)),view=new DataView(bytes.buffer)
 let pos=8,width=0,height=0,kind=-1,seenData=false,dataBytes=0,chunks=0
 const ancillary=new Set<string>()
 while(pos+12<=bytes.length&&++chunks<=128){
  const n=view.getUint32(pos),type=raw.slice(pos+4,pos+8),start=pos+8,end=start+n
  if(end+4>bytes.length)return null
  let crc=0xffffffff;for(let i=pos+4;i<end;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8)
  if((crc^0xffffffff)>>>0!==view.getUint32(end))return null
  if(chunks===1){
   if(type!=='IHDR'||n!==13)return null
   width=view.getUint32(start);height=view.getUint32(start+4);kind=bytes[start+9]
   if(!width||!height||width>2048||height>2048||width*height>4194304||bytes[start+8]!==8||![0,2,4,6].includes(kind)||bytes[start+10]||bytes[start+11]||bytes[start+12])return null
  }else if(type==='IDAT'){seenData=true;dataBytes+=n}
  else if(type==='IEND'){return n===0&&seenData&&dataBytes>0&&end+4===bytes.length?{width,height}:null}
  else {
   const sizes:Record<string,number>={sRGB:1,gAMA:4,cHRM:32,pHYs:9}
   if(seenData||!Object.hasOwn(sizes,type)||n!==sizes[type]||ancillary.has(type))return null
   ancillary.add(type)
  }
  pos=end+4
 }
 return null
}
