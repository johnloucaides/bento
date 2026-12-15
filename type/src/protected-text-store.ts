// Protected local undo: content only, no standalone recovery or sync state.
import {decodeText,type TextDoc,type TextBlock} from './protected-text-profile.ts';

const LIMIT=200;
// Serialized UTF-16 units, not a measurement or guarantee of heap residency.
const BUDGET=8_000_000;
type Snapshot={block:string|null;json:string};
type Journal={entries:Snapshot[];units:number};
const journal=():Journal=>({entries:[],units:0});
function push(j:Journal,s:Snapshot){
  j.entries.push(s);j.units+=s.json.length;
  while(j.entries.length>LIMIT||j.units>BUDGET){j.units-=j.entries.shift()!.json.length;}
}
function pop(j:Journal){const s=j.entries.pop();if(s)j.units-=s.json.length;return s;}
function freeze<T>(v:T):T{
  if(v&&typeof v==='object'&&!Object.isFrozen(v)){
    for(const child of Object.values(v))freeze(child);
    Object.freeze(v);
  }
  return v;
}
const validated=(d:TextDoc,decode:(json:string)=>TextDoc)=>freeze(decode(JSON.stringify(d)));
const metadata=(d:TextDoc)=>{const {title,body,page,...rest}=d;void title;void body;void page;return JSON.stringify(rest);};

export class TextStore {
  revision=0;
  dirty=false;
  #readOnly=false;
  #doc:TextDoc;
  readonly #decode:(json:string)=>TextDoc;
  #undo=journal();
  #redo=journal();
  #run:{block:string;name:string}|null=null;
  constructor(doc:TextDoc,decode:(json:string)=>TextDoc=decodeText){this.#decode=decode;this.#doc=validated(doc,decode);this.#readOnly=doc.readonly===true;}
  get doc():TextDoc{return this.#doc;}
  get readOnly(){return this.#readOnly||this.#doc.readonly===true;}
  set readOnly(value:boolean){
    this.#readOnly=value;
    if(value){this.#undo=journal();this.#redo=journal();this.#run=null;}
  }
  get canUndo(){return !this.readOnly&&this.#undo.entries.length>0;}
  get canRedo(){return !this.readOnly&&this.#redo.entries.length>0;}
  get historyUnits(){return this.#undo.units+this.#redo.units;}
  get undoDepth(){return this.#undo.entries.length;}
  setDirty(dirty:boolean){this.dirty=dirty;}
  breakRun(){this.#run=null;}
  #snapshot(block:string|null):Snapshot{
    if(block===null)return {block,json:JSON.stringify({title:this.doc.title,body:this.doc.body,page:this.doc.page})};
    const b=this.doc.body.find(x=>x.id===block);if(!b)throw Error('missing block');
    return {block,json:JSON.stringify(b)};
  }
  #publish(next:TextDoc){this.#doc=next;this.revision++;this.dirty=true;}
  change(fn:(d:TextDoc)=>void){
    if(this.readOnly)return false;
    const draft=structuredClone(this.doc);fn(draft);
    const next=validated(draft,this.#decode);
    if(metadata(next)!==metadata(this.doc))throw Error('non-editable metadata changed');
    push(this.#undo,this.#snapshot(null));this.#redo=journal();this.#run=null;
    this.#publish(next);return true;
  }
  changeBlock(id:string,fn:(b:TextBlock)=>TextBlock,run?:string){
    if(this.readOnly)return false;
    const i=this.doc.body.findIndex(b=>b.id===id);if(i<0)throw Error('missing block');
    const prev=this.doc.body[i],next=fn(structuredClone(prev));
    if(next.id!==id)throw Error('identity changed');
    if((prev.kind==='cell')!==(next.kind==='cell')||JSON.stringify(prev.cell)!==JSON.stringify(next.cell))throw Error('table structure requires document scope');
    const body=this.doc.body.slice();body[i]=next;
    const valid=validated({...this.doc,body},this.#decode);
    if(run===undefined||this.#run?.block!==id||this.#run.name!==run)push(this.#undo,this.#snapshot(id));
    this.#redo=journal();this.#run=run===undefined?null:{block:id,name:run};
    this.#publish(valid);return true;
  }
  #travel(source:Journal,target:Journal){
    if(this.readOnly)return false;
    const s=source.entries.at(-1);if(!s)return false;
    let draft:TextDoc;
    if(s.block===null){
      const content=JSON.parse(s.json) as Pick<TextDoc,'title'|'body'|'page'>;
      draft={...this.doc,title:content.title,body:content.body,page:content.page};
    }else{
      const body=this.doc.body.slice(),i=body.findIndex(b=>b.id===s.block);
      if(i<0)throw Error('undo block missing');
      const b=JSON.parse(s.json) as TextBlock;if(b.id!==s.block)throw Error('undo identity mismatch');
      body[i]=b;draft={...this.doc,body};
    }
    const next=validated(draft,this.#decode),inverse=this.#snapshot(s.block);
    pop(source);push(target,inverse);this.#run=null;this.#publish(next);return true;
  }
  undo(){return this.#travel(this.#undo,this.#redo);}
  redo(){return this.#travel(this.#redo,this.#undo);}
}
