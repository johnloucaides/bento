const {test}=require('node:test'),a=require('node:assert/strict');
const {iconMarkup,decorateTool,setIcon}=require('../../out/protected-workspace/test-fixtures/office-icons.js');
// A narrow fake DOM for decorator contract only; not a browser rendering test.
function node(tag='button'){
 const n={tagName:tag.toUpperCase(),textContent:'',title:'',dataset:{},children:[],attrs:new Map(),classList:new Set(),disabled:false};
 n.ownerDocument={createElement:node};n.getAttribute=k=>n.attrs.get(k)??null;n.setAttribute=(k,v)=>n.attrs.set(k,v);n.replaceChildren=(...children)=>{n.children=children;};return n;
}
test('original and new office glyphs share one static accessible SVG recipe',()=>{
 for(const name of ['bold','italic','underline','strike','code','undo','redo','save','bullets','numbers','left','center','right','justify','table','margins','furniture','text','shapes','notes','download','rowAdd','colRemove']){
  const s=iconMarkup(name);a.match(s,/viewBox="0 0 24 24"/);a.match(s,/stroke="currentColor"/);a.match(s,/aria-hidden="true" focusable="false"/);a.doesNotMatch(s,/<(?:script|image|use|foreignObject)|\bon\w+=|\bhref=/i);
 }
});
test('decorating an existing action preserves handler and permission state',()=>{
 const b=node();b.textContent='Bold';b.disabled=true;b.setAttribute('aria-pressed','true');const handler=()=>42;b.onclick=handler;decorateTool(b);a.equal(b.onclick,handler);a.equal(b.disabled,true);a.equal(b.getAttribute('aria-pressed'),'true');a.equal(b.getAttribute('aria-label'),'Bold');a.match(b.title,/Ctrl/);a(b.classList.has('office-icon-only'));a.equal(b.children[1].textContent,'Bold');const first=b.children;decorateTool(b);a.equal(b.children,first);
});
test('file actions stay labeled and unrecognized controls remain untouched',()=>{
 const b=node();b.textContent='Save revision';decorateTool(b);a(!b.classList.has('office-icon-only'));a.equal(b.children[1].textContent,'Save revision');const other=node();other.textContent='Not a toolbar action';decorateTool(other);a.equal(other.children.length,0);
 const custom=node();setIcon(custom,'left','Align left',true);a.equal(custom.getAttribute('aria-label'),'Align left');a(custom.classList.has('office-icon-only'));
});
