const PLACEHOLDER = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1000 400\"><rect width=\"1000\" height=\"400\" rx=\"12\" fill=\"#101820\"/><rect width=\"1000\" height=\"55\" fill=\"#254650\"/><text x=\"24\" y=\"37\" font-size=\"24\" fill=\"#ffffff\">Linux lab — offline</text><text x=\"24\" y=\"115\" font-size=\"24\" fill=\"#68d5c2\">Start the lab in the terminal-enabled presentation.</text><text x=\"24\" y=\"170\" font-size=\"20\" fill=\"#ffffff\">The guest resets when closed or when leaving the slide.</text></svg>";
export function terminalElement(id,x,y,w,h){
 return {type:"embed",id,name:"Linux lab",x,y,w,h,rotation:0,opacity:1,app:"bento/linux-lab",view:PLACEHOLDER,doc:{format:"bento/linux-lab",version:1}};
}
export function convert(ast,{docId,title="Presentation",loadImage,slideLevel=2,enableLab=false}={}){
 if(!docId||!Array.isArray(ast.blocks))throw Error("Invalid input");
 const theme={background:"#101820",color:"#F4F6F8",accent:"#68D5C2",fontFamily:"system-ui, sans-serif"},slides=[],assets={},diagnostics=[];
 const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
 function inline(ns){return ns.map(n=>{const c=n.c;switch(n.t){case"Str":return esc(c);case"Space":case"SoftBreak":return" ";case"LineBreak":return"<br>";case"Strong":return"<strong>"+inline(c)+"</strong>";case"Emph":return"<em>"+inline(c)+"</em>";case"Code":return"<code>"+esc(c[1])+"</code>";case"Link":return inline(c[1])+" ("+esc(c[2][0])+")";case"Math":diagnostics.push("Math retained as source");return esc(c[1]);default:throw Error("Unsupported inline: "+n.t)}}).join("")}
 let s,y=150;
 function slide(name){s={id:"s"+(slides.length+1),name,background:theme.background,transition:"none",notes:"",elements:[]};slides.push(s);y=150;put(name,48,88,48);}
 function put(html,fontSize=30,h=65,top=null,fontFamily=theme.fontFamily){if(top===null&&y+h>660)slide(s.name+" (continued)");if(h>500)throw Error("Block too tall: split source");s.elements.push({id:s.id+"-e"+(s.elements.length+1),type:"text",x:72,y:top??y,w:1136,h,rotation:0,opacity:1,html,fontSize,fontFamily,fontWeight:fontSize>40?700:400,color:theme.color,align:"left",valign:"top",lineHeight:1.2});if(top===null)y+=h+14;}
 function body(ns,prefix=""){const html=prefix+inline(ns);put(html,30,Math.max(46,Math.ceil(html.replace(/<[^>]*>/g,"").length/60)*40+10));}
 function block(b){const c=b.c;switch(b.t){
 case"Header":if(c[0]<=slideLevel)slide(inline(c[2]));else put(inline(c[2]),36,65);break;
 case"HorizontalRule":if(s.elements.length>1)slide("Slide "+(slides.length+1));break;
 case"Para":case"Plain":if(c.length===1&&c[0].t==="Image"){const [,caption,[src]]=c[0].c;if(!loadImage)throw Error("No image resolver");const a=loadImage(src);assets[a.key]=a.data;if(y+300>660)slide(s.name+" (continued)");s.elements.push({id:s.id+"-e"+(s.elements.length+1),type:"image",x:72,y,w:1136,h:280,rotation:0,opacity:1,src:"asset:"+a.key,fit:"contain",radius:0});y+=294;if(caption.length)body(caption);}else body(c);break;
 case"Figure":{
 const contents=c[2],caption=c[1][1];if(contents.length!==1||!["Plain","Para"].includes(contents[0].t)||contents[0].c.length!==1||contents[0].c[0].t!=="Image")throw Error("Complex figure unsupported");
 const img=contents[0].c[0];block({t:"Plain",c:[{...img,c:[img.c[0],[],img.c[2]]}]});
 for(const p of caption){if(!["Plain","Para"].includes(p.t))throw Error("Complex figure caption");body(p.c);}break;}
 case"Table":{
 const [,caption,spec,head,bodies,foot]=c;if(!Array.isArray(spec)||spec.length<1||spec.length>8)throw Error("Table requires 1–8 columns");
 const headers=head[1],data=[];if(headers.length>1)throw Error("Multiple table headers unsupported");
 for(const b of bodies){if(b[1]!==0||b[2].length)throw Error("Complex row headers unsupported");data.push(...b[3]);}data.push(...foot[1]);
 const row=r=>{if(r[1].length!==spec.length)throw Error("Nonrectangular table");return{cells:r[1].map(cell=>{if(cell[2]!==1||cell[3]!==1)throw Error("Merged table cells unsupported");if(cell[4].some(p=>!["Plain","Para"].includes(p.t)))throw Error("Complex table cell");return{html:cell[4].map(p=>inline(p.c)).join("<br>"),align:({AlignRight:"right",AlignCenter:"center"})[cell[1].t]??"left"};})};};
 const hs=headers.map(row),rs=data.map(row);if(!hs.length&&!rs.length)throw Error("Empty table");for(const p of caption[1]){if(!["Plain","Para"].includes(p.t))throw Error("Complex table caption");body(p.c);}
 const cols=spec.map(()=>({w:1136/spec.length}));let i=0;do{const group=[...hs,...rs.slice(i,i+7-hs.length)];if(y+group.length*52+10>660)slide(s.name+" (continued)");s.elements.push({id:s.id+"-e"+(s.elements.length+1),type:"table",x:72,y,w:1136,h:group.length*52+10,rotation:0,opacity:1,columns:cols,rows:group,header:!!hs.length,style:{fontSize:24,fontFamily:theme.fontFamily,color:theme.color,headerBg:"#254650",headerColor:theme.color,borderColor:"#526775",borderWidth:1,cellPadX:12,cellPadY:7}});y+=group.length*52+24;i+=7-hs.length;}while(i<rs.length);
 diagnostics.push("Table layout uses equal column widths; inspect rendered output");break;}
 case"CodeBlock":{const lines=c[1].split("\n");for(let i=0;i<lines.length;i+=12){const chunk=lines.slice(i,i+12);if(chunk.some(l=>l.length>90))diagnostics.push("Long code line may overflow");put(chunk.map(l=>esc(l).replace(/ /g,"&nbsp;")).join("<br>"),24,chunk.length*32+10,null,"monospace");}break;}
 case"BulletList":case"OrderedList":(b.t==="BulletList"?c:c[1]).forEach((item,i)=>{if(item.length!==1||!["Plain","Para"].includes(item[0].t))throw Error("Complex list unsupported");body(item[0].c,b.t==="BulletList"?"• ":String(c[0][0]+i)+". ");});break;
 case"RawBlock":if(c[0]==="html"&&/^<!--[\s\S]*-->$/.test(c[1].trim()))s.notes+=c[1].trim().slice(4,-3).trim()+"\n";else throw Error("Raw block rejected");break;
 case"Div":if(c[0][1].includes("terminal")){if(!enableLab)throw Error("Linux lab requires terminal-enabled shell");if(c[0][2].length||c[0][1].some(k=>k!=="terminal"))throw Error("Unsupported lab attributes");for(const item of c[1])block(item);if(y+340>660)slide(s.name+" (continued)");s.elements.push(terminalElement(s.id+"-e"+(s.elements.length+1),72,y,1136,340));y+=354;}else if(c[0][1].includes("notes")){for(const p of c[1]){if(!["Para","Plain"].includes(p.t))throw Error("Complex note");s.notes+=inline(p.c).replace(/<[^>]*>/g,"")+"\n";}}else{diagnostics.push("Div layout ignored");c[1].forEach(block);}break;
 case"BlockQuote":diagnostics.push("Blockquote represented as text");c.forEach(block);break;
 default:throw Error("Unsupported block: "+b.t);
 }}
 for(const b of ast.blocks){if(!s&&!(b.t==="Header"&&b.c[0]<=slideLevel))slide(esc(title));block(b)}if(!slides.length)throw Error("No slides");return{doc:{format:"bento/slides",version:1,docId,title,size:{width:1280,height:720},theme,slides,assets,modified:"1970-01-01T00:00:00.000Z"},diagnostics};
}
export function assemble(shell,doc){
 const re=/<script\b(?=[^>]*\bid=["']bento-doc["'])(?=[^>]*\btype=["']application\/bento\+json["'])[^>]*>[\s\S]*?<\/script\s*>/gi;
 const matches=[...shell.matchAll(re)];if(matches.length!==1)throw Error("Expected exactly one Bento document block");
 const old=matches[0][0],start=old.indexOf(">")+1,end=old.toLowerCase().lastIndexOf("</script");
 const prior=old.slice(start,end).trim();
 // A freshly compiled, hash-pinned upstream shell intentionally contains no document.
 if(prior && JSON.parse(prior).format!=="bento/slides")throw Error("Wrong format");
 if(doc?.format!=="bento/slides")throw Error("Wrong replacement format");
 const encoded=JSON.stringify(doc).replace(/</g,"\\u003c");
 const result=shell.slice(0,matches[0].index)+old.slice(0,start)+encoded+old.slice(end)+shell.slice(matches[0].index+old.length);
 const title=doc.title.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
 if(!/<title>[\s\S]*?<\/title>/i.test(result))throw Error("Missing title");return result.replace(/<title>[\s\S]*?<\/title>/i,()=>"<title>"+title+"</title>");
}
