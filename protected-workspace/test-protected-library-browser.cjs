const {readFileSync,writeFileSync,mkdtempSync,rmSync}=require('node:fs');const {tmpdir}=require('node:os');const {join}=require('node:path');const {execFileSync}=require('node:child_process');const assert=require('node:assert/strict');
const dir=mkdtempSync(join(tmpdir(),'bento-library-ui-'));
try {
 const controller=readFileSync('out/protected-library.js','utf8'),view=readFileSync('out/protected-library-view.js','utf8');
 const harness=`
(async()=>{
 const check=v=>{if(!v)throw Error('assertion failed')};const tick=()=>new Promise(r=>setTimeout(r,0));
 const id=n=>n.repeat(32),calls=[];let requests=0;
 const provider={list:async req=>{requests++;return {entries:[{id:id('1'),revision:id('a'),title:'<img src=x> Example',canEdit:false,availability:'local'},{id:id('2'),revision:id('b'),title:'Remote',canEdit:true,availability:'remote'}],next:null}},launch:async req=>{calls.push(req);return 'accepted'}};
 const states=Object.fromEntries(['idle','loading','ready','error','launching','accepted','denied','stale','closed'].map(x=>[x,x]));
 const labels={heading:'Library',search:'Search',refresh:'Refresh',more:'More',view:'View',edit:'Edit',close:'Close',empty:'Empty',states,availability:{local:'Local',remote:'Remote',synthetic:'Synthetic'}};
 const root=document.querySelector('main');const mounted=libraryView.mountProtectedLibrary(root,provider,labels);await tick();
 const rows=root.querySelectorAll('li');check(rows.length===2&&rows[0].querySelector('strong').textContent==='<img src=x> Example'&&!root.querySelector('img'));
 check(rows[0].querySelectorAll('button')[1].disabled);check([...rows[1].querySelectorAll('button')].every(b=>b.disabled));
 rows[0].querySelector('button').click();await tick();check(calls.length===1&&calls[0].revision===id('a')&&calls[0].mode==='view'&&root.querySelector('[role=status]').textContent==='accepted');
 root.querySelector('form').dispatchEvent(new Event('submit',{cancelable:true}));await tick();check(requests===2);
 mounted.close();check(root.childNodes.length===0);document.body.textContent='LIBRARY_UI_PASS';
})().catch(()=>{document.body.textContent='LIBRARY_UI_FAIL'});
`;
 const file=join(dir,'test.html');writeFileSync(file,'<!doctype html><main></main><script>const controller=(()=>{const exports={};'+controller+';return exports})();const libraryView=(()=>{const exports={};const require=()=>controller;'+view+';return exports})();'+harness+'</script>');
 const output=execFileSync(process.env.CHROMIUM||'chromium',['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=2000','--dump-dom','file://'+file],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
 assert.match(output,/<body>LIBRARY_UI_PASS<\/body>/);console.log('Synthetic library browser UI: PASS');
}finally{rmSync(dir,{recursive:true,force:true})}
