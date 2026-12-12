const {readFileSync,writeFileSync,mkdtempSync,rmSync}=require('node:fs');const {tmpdir}=require('node:os');const {join}=require('node:path');const {execFileSync}=require('node:child_process');const assert=require('node:assert/strict');
const dir=mkdtempSync(join(tmpdir(),'bento-protected-ui-'));
try {
 const source=readFileSync(process.argv[2]||'out/protected-editor.js','utf8');
 const harness=`
(async()=>{
 const check=(v)=>{if(!v)throw Error('assertion failed')};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const {mountProtectedEditor}=exports;
 let saves=0,closes=0,dirty=false,mode='saved';
 const doc={docId:'fixture',title:'Initial',slides:[{id:'a',notes:'first'},{id:'b',notes:'second'}]};
 const store={doc,get dirty(){return dirty},readOnly:false,commit(fn){fn();dirty=true;mode='dirty'}};
 const session={store,status:()=>mode,save:async()=>{saves++;dirty=false;mode='saved';return mode},close:async()=>{closes++}};
 const labels={title:'Title',notes:'Notes',slide:'Slide',save:'Save',close:'Close',previous:'Previous',next:'Next',readOnly:'Read only',saving:'Saving',states:{saved:'Saved',dirty:'Dirty',retry:'Retry',conflict:'Conflict',denied:'Denied',closed:'Closed'}};
 const root=document.querySelector('main');const mounted=mountProtectedEditor(root,session,labels,20);
 const input=root.querySelector('input'),notes=root.querySelector('textarea'),buttons=root.querySelectorAll('button');
 input.value='Changed';input.dispatchEvent(new Event('input'));await wait(60);check(saves===1&&doc.title==='Changed'&&root.querySelector('[role=status]').textContent==='Saved');
 buttons[1].click();check(notes.value==='second');notes.value='edited notes';notes.dispatchEvent(new Event('input'));buttons[2].click();await wait(60);check(saves===2&&doc.slides[1].notes==='edited notes');
 await mounted.close();check(root.childNodes.length===0&&closes===1);
 store.readOnly=true;mode='saved';const viewer=mountProtectedEditor(root,session,labels);check(root.querySelector('input').readOnly&&root.querySelectorAll('button')[2].disabled);await viewer.close();
 document.body.textContent='PROTECTED_BROWSER_PASS';
})().catch(()=>{document.body.textContent='PROTECTED_BROWSER_FAIL'});
`;
 const file=join(dir,'test.html');writeFileSync(file,'<!doctype html><main></main><script>const exports={};\n'+source+'\n'+harness+'\n</script>');
 const output=execFileSync(process.env.CHROMIUM||'chromium',['--headless','--no-sandbox','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=1500','--dump-dom','file://'+file],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','ignore']});
 assert.match(output,/<body>PROTECTED_BROWSER_PASS<\/body>/);console.log('Synthetic browser editor: PASS');
}finally{rmSync(dir,{recursive:true,force:true})}
