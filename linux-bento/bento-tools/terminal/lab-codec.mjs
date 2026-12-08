// Fixed 13-bit / 2-character coding, compatible with Bento's b91 in script text.
// JSON-safe alphabet replaces '"' and '\' with '>' and '{', so JSON escaping
// does not erase the size benefit. '<' is excluded from both alphabets.
export const SCRIPT_ALPHABET=Array.from({length:94},(_,i)=>String.fromCharCode(33+i)).filter(c=>!'<>{'.includes(c)).join('')
export const JSON_ALPHABET=Array.from({length:94},(_,i)=>String.fromCharCode(33+i)).filter(c=>!'<"\\'.includes(c)).join('')
const alphabet=mode=>mode==='b91'?SCRIPT_ALPHABET:mode==='b91-json'?JSON_ALPHABET:(()=>{throw Error('Unknown b91 alphabet')})()
export function encode91(bytes,mode='b91-json'){
 const a=alphabet(mode);let acc=0,nb=0;const out=[]
 for(const b of bytes){acc=acc*256+b;nb+=8;while(nb>=13){nb-=13;const v=acc>>>nb;acc&=(1<<nb)-1;out.push(a[(v/91)|0],a[v%91])}}
 if(nb>6){const v=acc<<(13-nb);out.push(a[(v/91)|0],a[v%91])}else if(nb)out.push(a[acc<<(6-nb)])
 return out.join('')
}
export function decode91(text,mode='b91-json',max=64*1024*1024){
 const a=alphabet(mode),map=new Int16Array(128).fill(-1);for(let i=0;i<a.length;i++)map[a.charCodeAt(i)]=i
 const n=text.length,size=Math.floor((Math.floor(n/2)*13+(n%2)*6)/8)
 if(!Number.isSafeInteger(size)||size>max)throw Error('b91 size limit')
 const out=new Uint8Array(size);let acc=0,nb=0,p=0
 const c=i=>{const k=text.charCodeAt(i),v=k<128?map[k]:-1;if(v<0)throw Error('Invalid b91 character');return v}
 for(let i=0;i<n;i+=2){const pair=i+1<n;const v=pair?c(i)*91+c(i+1):c(i),bits=pair?13:6;if(v>=2**bits)throw Error('Invalid b91 digit pair');acc=(acc<<bits)|v;nb+=bits;while(nb>=8){nb-=8;out[p++]=(acc>>>nb)&255}acc&=(1<<nb)-1}
 if(acc!==0||p!==size||n!==Math.floor(size*8/13)*2+(size*8%13>6?2:size*8%13?1:0))throw Error('Noncanonical b91 tail')
 return out
}
export function encodeParts(bytes){
 const parts=[];for(let p=0;p<bytes.length;p+=24576)parts.push(encode91(bytes.subarray(p,p+24576)))
 return parts
}
export function decodeParts(parts,encoding,max){
 if(!Array.isArray(parts)||!parts.length)throw Error('Missing payload')
 if(encoding!==undefined&&encoding!=='base64'&&encoding!=='b91-json')throw Error('Unknown payload encoding')
 const chunks=[];let n=0
 for(const s of parts){
  if(typeof s!=='string'||!s.length||s.length>32768)throw Error('Invalid encoded chunk')
  let bytes
  if(encoding==='b91-json')bytes=decode91(s,'b91-json',max-n)
  else {if(s.length%4||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s))throw Error('Invalid base64');bytes=Uint8Array.from(atob(s),c=>c.charCodeAt(0))}
  n+=bytes.length;if(n>max)throw Error('Payload size limit');chunks.push(bytes)
 }
 if(!n)throw Error('Empty payload')
 const all=new Uint8Array(n);let p=0;for(const b of chunks){all.set(b,p);p+=b.length}return all
}
