import {convert,assemble} from './converter.mjs';
function smoke(){
 const ast={blocks:[{t:"Header",c:[2,["",[],[]],[{t:"Str",c:"Test"}]]},{t:"Para",c:[{t:"Strong",c:[{t:"Str",c:"</script><img onerror=x>"}]}]},{t:"RawBlock",c:["html","<!-- speaker -->"]}]};
 const shell='<title>Original</title><script type="application/bento+json" id="bento-doc">{"format":"bento/slides"}</script><script>console.log(1)</script>';
 const r=convert(ast,{docId:"00000000-0000-4000-8000-000000000001"}),html=assemble(shell,r.doc);
 if(r.doc.slides.length!==1||r.doc.slides[0].notes!=="speaker\n"||!html.includes("\\u003cstrong>")||html.includes("<img onerror=x>")||!html.endsWith("<script>console.log(1)</script>"))throw Error("smoke failed");
 let rejected=false;try{convert({blocks:[{t:"DefinitionList",c:[]}]},{docId:"test"})}catch{rejected=true}if(!rejected)throw Error("unsupported table accepted");
 rejected=false;try{assemble(shell+shell,r.doc)}catch{rejected=true}if(!rejected)throw Error("multiple blocks accepted");
}
smoke();console.log('smoke passed');

function test(convert){
 const a=["",[],[]],p=x=>({t:"Plain",c:[{t:"Str",c:x}]}),al={t:"AlignDefault"},cell=x=>[a,al,1,1,[p(x)]],row=(x,y)=>[a,[cell(x),cell(y)]];
 const fixture={blocks:[{t:"Header",c:[2,a,p("Lab").c]},{t:"Figure",c:[a,[null,[p("caption")]],[{t:"Plain",c:[{t:"Image",c:[a,p("caption").c,["pic.png",""]]}]}]]},{t:"Table",c:[a,[null,[]],[[al,{t:"ColWidthDefault"}],[al,{t:"ColWidthDefault"}]],[a,[row("A","B")]],[[a,0,[],[row("1","2")]]],[a,[]]]},{t:"RawBlock",c:["html","<!-- note -->"]}]};
 const opts={docId:"00000000-0000-4000-8000-000000000001",loadImage:()=>({key:"pic",data:"data:image/png;base64,AA=="})};
 const r=convert(fixture,opts),els=r.doc.slides.flatMap(s=>s.elements),t=els.find(e=>e.type==="table");
 if(els.filter(e=>e.type==="image").length!==1||els.filter(e=>e.html==="caption").length!==1||t.rows[0].cells[0].html!=="A"||t.rows[1].cells[1].html!=="2"||!r.doc.slides.some(s=>s.notes==="note\n"))throw Error("figure/table test failed");
 fixture.blocks[2].c[3][1][0][1][0][2]=2;let reject=false;try{convert(fixture,opts)}catch{reject=true}if(!reject)throw Error("merged table accepted");
}
test(convert);console.log('figure/table regression passed');

const labAst={blocks:[{t:'Header',c:[2,['',[],[]],[{t:'Str',c:'Linux'}]]},{t:'Div',c:[['',['terminal'],[]],[]]}]};
let labRejected=false;try{convert(labAst,{docId:'test'})}catch{labRejected=true}if(!labRejected)throw Error('Stock shell accepted lab');
const lab=convert(labAst,{docId:'test',enableLab:true}).doc.slides[0].elements[1];if(lab.type!=='embed'||lab.app!=='bento/linux-lab'||lab.doc.version!==1)throw Error('Missing lab embed');

const emptyShell='<title>bento/slides</title><script type="application/bento+json" id="bento-doc"></script><script>console.log(1)</script>';
const exampleDoc=convert(labAst,{docId:'test',enableLab:true}).doc;
const compiled=assemble(emptyShell,exampleDoc);
if(!compiled.includes('"format":"bento/slides"')||!compiled.endsWith('<script>console.log(1)</script>'))throw Error('Empty upstream shell splice failed');
for(const prior of ['{"format":"bento/doc"}','not json']){let rejected=false;try{assemble(emptyShell.replace('id="bento-doc">','id="bento-doc">'+prior),exampleDoc)}catch{rejected=true}if(!rejected)throw Error('Invalid previous document accepted');}
console.log('empty shell regression passed');
