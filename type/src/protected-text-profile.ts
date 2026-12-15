// Restricted text profile shared by the protected editor and model tests.
import type { Mark } from './mark-types.ts';

const kinds = ['para', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol', 'cell'] as const;
export const TABLE_LIMITS = {columns: 10, rows: 50} as const;
export type Kind = typeof kinds[number];
export const markKinds = ['b','i','u','s','code'] as const;
export type SafeMark = typeof markKinds[number];
export const ALIGNMENTS = ['left','center','right','justify'] as const;
export const LINE_HEIGHTS = [1,1.15,1.5,2] as const;
export const PARAGRAPH_SPACING = [0,6,12,18,24,36,48,72,96] as const;
export type ParagraphFormat = {align?:typeof ALIGNMENTS[number];lh?:typeof LINE_HEIGHTS[number];sb?:typeof PARAGRAPH_SPACING[number];sa?:typeof PARAGRAPH_SPACING[number]};
// Restricted range attributes are separate from upstream marks: no external
// fonts, arbitrary CSS, or unbounded values enter the protected profile.
export const TEXT_STYLE_CHOICES = {
  family:['serif','sans-serif','monospace','Arial','Georgia','Verdana'],
  size:[8,10,12,14,16,18,20,24,28,32,36,48,72],
  color:['#181818','#444444','#991b1b','#9a3412','#166534','#1d4ed8','#6b21a8','#ffffff'],
  highlight:['#fef08a','#bbf7d0','#bfdbfe','#fecdd3','#fed7aa','#e9d5ff','#e5e7eb'],
} as const;
export type TextStyleKind=keyof typeof TEXT_STYLE_CHOICES;
export type TextStyleValue=(typeof TEXT_STYLE_CHOICES)[TextStyleKind][number];
export type TextStyleValues=Partial<{[K in TextStyleKind]:(typeof TEXT_STYLE_CHOICES)[K][number]}>;
export type TextStyleRun={kind:TextStyleKind;from:number;to:number;value:TextStyleValue};
export const TEXT_STYLE_KINDS=Object.keys(TEXT_STYLE_CHOICES) as TextStyleKind[];
export function validStyleValue(kind:TextStyleKind,value:unknown):boolean {
  return (TEXT_STYLE_CHOICES[kind] as readonly unknown[]).includes(value);
}
export type TextBlock = ParagraphFormat & { textStyles?:TextStyleRun[]; id: string; kind: Kind; text: string; marks?: Mark[]; cell?: {table:string;cols:number;head?:boolean} };
export type TextDoc = {
  format: 'bento/type'; version: 1; docId: string; title: string;
  page: { width: number; height: number; marginX: number; marginTop: number; marginBottom: number; header?:string; footer?:string; numbering?:PageNumbering };
  body: TextBlock[]; footnotes: Record<string, never>; revisions: never[];
  signatures: Record<string, never>; readonly?: boolean;
};
// CSS pixels at 96 dpi; A4 is rounded to integer pixels. The legacy
// Letter page remains the default, including its 104px margins.
export const PAPER_SIZES = {letter:[816,1056],a4:[794,1123],legal:[816,1344]} as const;
export type PaperSize=keyof typeof PAPER_SIZES;
export const PAGE_MARGINS=[24,48,72,96,104,120,144] as const;
export type PageMargin=typeof PAGE_MARGINS[number];
export const PAGE_NUMBERING=['none','number','total'] as const;
export type PageNumbering=typeof PAGE_NUMBERING[number];
export const PAGE_FURNITURE_LIMIT=128;
export type PageLayout=TextDoc['page'];
// Single-line plain text; exclude control characters, including bidi overrides.
export function validFurniture(v:unknown):v is string{
  return typeof v==='string'&&v.length<=PAGE_FURNITURE_LIMIT&&scalarText(v)&&!/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(v);
}
export function pageFurniture(p:PageLayout,n:number,count:number,complete=true){
  if(!Number.isInteger(n)||!Number.isInteger(count)||n<1||n>count||count>2000)throw Error('invalid page index');
  return {header:p.header??'',footer:p.footer??'',number:p.numbering==='number'?String(n):p.numbering==='total'?`Page ${n} of ${count}${complete?'':'+'}`:''};
}
export const DEFAULT_PAGE:Readonly<PageLayout>=Object.freeze({width:816,height:1056,marginX:104,marginTop:104,marginBottom:104});
export function paperSize(p:PageLayout):PaperSize|undefined{
  return (Object.keys(PAPER_SIZES) as PaperSize[]).find(k=>{const [w,h]=PAPER_SIZES[k];return p.width===w&&p.height===h||p.width===h&&p.height===w;});
}
export function setPaperSize(p:PageLayout,size:PaperSize,landscape:boolean):PageLayout{
  if(!Object.hasOwn(PAPER_SIZES,size))throw Error('unsupported paper size');
  const [w,h]=PAPER_SIZES[size];return {...p,width:landscape?h:w,height:landscape?w:h};
}
function validPage(p:unknown):p is PageLayout{
  if(!object(p)||!keys(p,[...Object.keys(DEFAULT_PAGE),'header','footer','numbering']))return false;
  const v=p as unknown as PageLayout;
  return (v.header===undefined||validFurniture(v.header))&&(v.footer===undefined||validFurniture(v.footer))&&(v.numbering===undefined||PAGE_NUMBERING.includes(v.numbering))&&paperSize(v)!==undefined&&[v.marginX,v.marginTop,v.marginBottom].every(n=>PAGE_MARGINS.includes(n as PageMargin));
}
export const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (x: Record<string, unknown>, allowed: string[]) => Object.keys(x).every(k => allowed.includes(k));
export const validID = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
const empty = (x: unknown) => object(x) && !Object.keys(x).length;
// UTF-16 offsets are used throughout the editor and broker. Never allow a
// malformed scalar value or a mark boundary inside a surrogate pair.
export function scalarText(s:string):boolean {
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if(c>=0xd800&&c<=0xdbff){const next=s.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}
    else if(c>=0xdc00&&c<=0xdfff)return false;
  }
  return true;
}
export function textBoundary(s:string,n:number):boolean {
  return Number.isInteger(n)&&n>=0&&n<=s.length&&(n===0||n===s.length||!(s.charCodeAt(n)>=0xdc00&&s.charCodeAt(n)<=0xdfff));
}
const validText = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max && scalarText(x);

export function decodeText(json: string): TextDoc {
  if (json.length > 2_000_000) throw new Error('document too large');
  const d: unknown = JSON.parse(json);
  if (!object(d) || !keys(d, ['format','version','docId','title','page','body','footnotes','revisions','signatures','readonly']) ||
      d.format !== 'bento/type' || d.version !== 1 || !validID(d.docId) || !validText(d.title, 256) ||
      (d.readonly !== undefined && typeof d.readonly !== 'boolean') ||
      !validPage(d.page) ||
      !empty(d.footnotes) || !empty(d.signatures) || !Array.isArray(d.revisions) || d.revisions.length ||
      !Array.isArray(d.body) || !d.body.length || d.body.length > 1000) throw new Error('unsupported text document profile');
  const seen = new Set<string>();
  for (const b of d.body) {
    if (!object(b) || !keys(b, ['id','kind','text','marks','cell','align','lh','sb','sa','textStyles']) || !validID(b.id) || seen.has(b.id) ||
        !kinds.includes(b.kind as Kind) || !validText(b.text, 100_000)) throw new Error('unsupported text block');
    if ((b.align!==undefined&&!ALIGNMENTS.includes(b.align as typeof ALIGNMENTS[number]))||
        (b.lh!==undefined&&!LINE_HEIGHTS.includes(b.lh as typeof LINE_HEIGHTS[number]))||
        (b.sb!==undefined&&!PARAGRAPH_SPACING.includes(b.sb as typeof PARAGRAPH_SPACING[number]))||
        (b.sa!==undefined&&!PARAGRAPH_SPACING.includes(b.sa as typeof PARAGRAPH_SPACING[number]))||
        (b.kind==='cell'&&(b.sb!==undefined||b.sa!==undefined)))throw Error('unsupported paragraph formatting');
    if(b.textStyles!==undefined){
      if(!Array.isArray(b.textStyles)||!b.textStyles.length||b.textStyles.length>256)throw Error('unsupported text styles');
      const groups=new Map<TextStyleKind,TextStyleRun[]>();
      for(const r of b.textStyles){
        if(!object(r)||!keys(r,['kind','from','to','value'])||!TEXT_STYLE_KINDS.includes(r.kind as TextStyleKind)||!validStyleValue(r.kind as TextStyleKind,r.value)||typeof r.from!=='number'||typeof r.to!=='number'||r.from>=r.to||!textBoundary(b.text,r.from)||!textBoundary(b.text,r.to))throw Error('invalid text style');
        const run=r as TextStyleRun;const group=groups.get(run.kind)??[];group.push(run);groups.set(run.kind,group);
      }
      for(const group of groups.values()){group.sort((a,b)=>a.from-b.from);for(let i=1;i<group.length;i++)if(group[i].from<group[i-1].to)throw Error('overlapping text styles');}
    }
    if (b.marks !== undefined) {
      if (!Array.isArray(b.marks) || !b.marks.length || b.marks.length > 256) throw Error('unsupported marks');
      for (const m of b.marks) {
        if (!object(m) || !keys(m,['t','from','to']) || !markKinds.includes(m.t as SafeMark) ||
            typeof m.from !== 'number' || typeof m.to !== 'number' || !Number.isInteger(m.from) || !Number.isInteger(m.to) ||
            m.from >= m.to || !textBoundary(b.text,m.from) || !textBoundary(b.text,m.to)) throw Error('unsupported mark');
      }
    }
    if (b.kind==='cell') {
      const c=b.cell;
      if(!object(c)||!keys(c,['table','cols','head'])||!validID(c.table)||typeof c.cols!=='number'||!Number.isInteger(c.cols)||c.cols<1||c.cols>TABLE_LIMITS.columns||(c.head!==undefined&&typeof c.head!=='boolean'))throw Error('invalid cell');
    } else if(b.cell!==undefined)throw Error('cell metadata on non-cell');
    seen.add(b.id);
  }
  const doc=d as unknown as TextDoc;
  const tables=new Set<string>();
  for(let i=0;i<doc.body.length;){
    const b=doc.body[i];if(b.kind!=='cell'){i++;continue;}
    const c=b.cell!;
    if(tables.has(c.table)||seen.has(c.table))throw Error('table identity collision');
    tables.add(c.table);
    let n=0;const head=c.head===true;
    while(i<doc.body.length&&doc.body[i].cell?.table===c.table){
      const p=doc.body[i].cell!;
      if(p.cols!==c.cols||(p.head===true)!==(head&&n<c.cols))throw Error('inconsistent table');
      n++;i++;
    }
    if(n%c.cols||n/c.cols>TABLE_LIMITS.rows)throw Error('incomplete or oversized table');
  }
  return doc;
}
export function blankText(docId: string): TextDoc {
  return decodeText(JSON.stringify({format:'bento/type', version:1, docId, title:'Untitled', page:DEFAULT_PAGE,
    body:[{id:id(),kind:'para',text:''}],footnotes:{},revisions:[],signatures:{}}));
}
