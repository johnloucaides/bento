const {readFileSync,writeFileSync,mkdtempSync,rmSync}=require('node:fs');const {tmpdir}=require('node:os');const {join}=require('node:path');const {execFileSync}=require('node:child_process');const assert=require('node:assert/strict');
const dir=mkdtempSync(join(tmpdir(),'bento-canvas-ui-'));
try{
 const source=readFileSync('out/protected-canvas.js','utf8');
 const media=readFileSync('out/protected-canvas-media.js','utf8');
 const harness=`
 try {
 const check=v=>{if(!v)throw Error('assertion failed')};
 const doc={size:{width:1280,height:720},slides:[{elements:[{id:'t',type:'text',x:1,y:2,w:200,h:100,html:'hello &amp; world'},{id:'r',type:'shape',shape:'rect',x:10,y:10,w:50,h:50,fill:'#123456'},{id:'img',type:'image',x:400,y:400,w:100,h:100,src:'https://invalid.example/never-fetch'}]}]};
 let writes=0,changed=0,writable=true;
 const root=document.querySelector('main'),m=exports.mountProtectedCanvas(root,{doc:()=>doc,index:()=>0,writable:()=>writable,commit:f=>{writes++;f()},changed:()=>changed++},{heading:'Canvas',approximate:'Approximate',unsupported:'Unsupported',select:'Select',apply:'Apply',text:'Text',geometry:['X','Y','W','H']});
 const select=root.querySelector('select');select.value='r';select.dispatchEvent(new Event('change'));const fields=root.querySelectorAll('input');fields[0].value='42';root.querySelectorAll('button')[0].click();check(doc.slides[0].elements[1].x===42&&writes===1&&changed===1);
 select.value='t';select.dispatchEvent(new Event('change'));root.querySelector('textarea').value='<img src=x>';root.querySelectorAll('button')[1].click();check(doc.slides[0].elements[0].html==='&lt;img src=x&gt;'&&writes===2);check(!root.querySelector('img,image,iframe,foreignObject'));
 writable=false;m.refresh();check([...root.querySelectorAll('input,textarea,button')].every(x=>x.disabled));m.close();check(!root.childNodes.length);
 writable=true;const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2uoAAAAASUVORK5CYII=';doc.assets={photo:png};doc.slides[0].elements.push({id:'local',type:'image',x:20,y:20,w:100,h:100,src:'asset:photo'});
 const second=exports.mountProtectedCanvas(root,{doc:()=>doc,index:()=>0,writable:()=>writable,commit:f=>{writes++;f()},changed:()=>changed++},{heading:'Canvas',approximate:'Approximate',unsupported:'Unsupported',select:'Select',apply:'Apply',text:'Text',geometry:['X','Y','W','H'],addShape:'Add shape'},{text:()=>({id:'new-text',type:'text',x:10,y:10,w:50,h:50,html:'Text'}),shape:()=>({id:'new-shape',type:'shape',shape:'rect',x:10,y:10,w:50,h:50})});
 check(root.querySelectorAll('image').length===1&&root.querySelector('image').getAttribute('href')===png);root.querySelector('button').click();check(doc.slides[0].elements.some(x=>x.id==='new-shape')&&writes===3);second.close();document.body.textContent='CANVAS_UI_PASS';
 }catch(e){document.body.textContent='CANVAS_UI_FAIL '+e.message}
 `;
 const file=join(dir,'test.html');writeFileSync(file,'<!doctype html><main></main><script>const media=(()=>{const exports={};'+media+';return exports})();const require=()=>media;const exports={};\n'+source+'\n'+harness+'\n</script>');
 const output=execFileSync(process.env.CHROMIUM||'chromium',['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--user-data-dir='+join(dir,'profile'),'--dump-dom','file://'+file],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
 assert.match(output,/<body>CANVAS_UI_PASS<\/body>/);console.log('Synthetic canvas UI: PASS');
}finally{rmSync(dir,{recursive:true,force:true})}
