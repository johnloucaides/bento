// SPDX-License-Identifier: MIT
// Reusable Requirements Studio template: standalone, built-in and kept workspace app.
// The actual template is committed with no project data; all work is synthetic.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const arg = (name, fallback) => process.argv.find(x => x.startsWith('--'+name+'='))?.slice(name.length+3)||fallback
const template=arg('template',fileURLToPath(new URL('../spaces/public-workspace/templates/Requirements-Studio.bento.html',import.meta.url)))
const shell=arg('shell',fileURLToPath(new URL('../spaces/dist-workspace/Bento_Workspace.bento.html',import.meta.url)))
const model = html => JSON.parse(/<script type="application\/bento\+json" id="bento-doc">([\s\S]*?)<\/script>/.exec(html)[1])
const initial=model(readFileSync(template,'utf8'))
assert.equal(initial.format,'bento/requirements')
assert.equal(initial.requirements.length,0)
assert.equal(initial.links.length,0)
assert.equal(initial.testInventory?.entries?.length||0,0)
assert.equal(initial.scope,'')
const dir=mkdtempSync(join(tmpdir(),'requirements-test-'))
const browser=await chromium.launch({executablePath: process.env.CHROME_PATH,headless:true})
const context=async()=>{
 const ctx=await browser.newContext({offline:true,acceptDownloads:true,viewport:{width:1400,height:900}})
 ctx.setDefaultTimeout(60000)
 await ctx.route(/^https?:/, r=>r.abort())
 await ctx.addInitScript(()=>{if(window===top)window.showSaveFilePicker=undefined})
 return ctx
}
const teaching=async(app)=>{await app.getByRole('button',{name:'Teaching example',exact:true}).click();await app.getByRole('button',{name:'Apply',exact:true}).click();await app.getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()}
const slot=page=>page.frameLocator('iframe:visible')
async function saveDownload(page,label,dest){const [d]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:label,exact:true}).click()]);await d.saveAs(dest)}
try{
 let c=await context(),page=await c.newPage()
 await page.goto(pathToFileURL(template).href)
 assert.equal(await page.evaluate(()=>window.bento.doc.requirements.length),0)
 await teaching(page)
 await page.locator('.req-list-row').nth(1).click()
 assert.equal(await page.locator('.net-why .linkrow').count(),1)
 const standalone=join(dir,'standalone.bento.html')
 await saveDownload(page,'Save analysis',standalone)
 const standaloneDoc=model(readFileSync(standalone,'utf8'))
 assert.equal(standaloneDoc.requirements.length,3)
 // Refusal, never a blank replacement, when an existing nonempty file cannot be read.
 const malformed=join(dir,'invalid.bento.html')
 writeFileSync(malformed,readFileSync(template,'utf8').replace(JSON.stringify(initial),JSON.stringify({...initial,version:99})))
 await page.goto(pathToFileURL(malformed).href)
 await page.getByRole('alert').filter({hasText:'unreadable or uses an unsupported format'}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Save analysis'}).count(),0)
 await c.close()
 console.log('PASS standalone template and invalid-file refusal')

 c=await context();page=await c.newPage();await page.goto(pathToFileURL(shell).href)
 await page.getByRole('button',{name:'New requirements',exact:true}).click()
 const first=await slot(page).locator('html').evaluate(()=>window.bento.doc.docId)
 assert.notEqual(first,initial.docId)
 assert.equal(await slot(page).locator('html').evaluate(()=>window.bento.doc.requirements.length),0)
 assert.equal(await page.locator('iframe:visible').getAttribute('sandbox').then(x=>x.includes('allow-same-origin')),false)
 await teaching(slot(page))
 await page.locator('.sp-apptitle:visible').fill('Synthetic requirements one')
 await page.locator('.sp-apptitle:visible').press('Enter')
 // Create the second from the menu, without saving the first analysis manually.
 await page.getByRole('button',{name:'New… — page, journal, issue'}).click()
 await page.getByRole('menuitem',{name:'New requirements',exact:true}).click()
 await slot(page).getByRole('button',{name:'Teaching example',exact:true}).waitFor()
 await page.locator('.sp-apptitle:visible').fill('Synthetic requirements two')
 await page.locator('.sp-apptitle:visible').press('Enter')
 const second=await slot(page).locator('html').evaluate(()=>window.bento.doc.docId)
 assert.notEqual(first,second)
 assert.equal(await slot(page).locator('html').evaluate(()=>window.bento.doc.requirements.length),0)
 // Existing imported analyses retain their original code, document, and trust gate.
 await page.getByRole('button',{name:'New… — page, journal, issue'}).click()
 const picker=page.waitForEvent('filechooser')
 await page.getByRole('menuitem',{name:'Import a Bento file…'}).click()
 await (await picker).setFiles(standalone)
 await slot(page).getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()
 await page.locator('.sp-apptitle:visible').fill('Imported requirements')
 await page.locator('.sp-apptitle:visible').press('Enter')
 assert.equal(await page.getByRole('button',{name:'New requirements',exact:true}).count(),1)
 // One workspace save must capture edits in the hidden built-in app.
 const f=join(dir,'workspace.bento.html');await saveDownload(page,'Save (⌘S)',f)
 const saved=model(readFileSync(f,'utf8'))
 const p1=saved.pages.find(x=>x.title==='Synthetic requirements one')
 const p2=saved.pages.find(x=>x.title==='Synthetic requirements two')
 const imported=saved.pages.find(x=>x.title==='Imported requirements')
 assert.equal(p1.app.shell,undefined);assert.equal(p2.app.shell,undefined)
 const one=JSON.parse(p1.app.block),two=JSON.parse(p2.app.block)
 assert.equal(one.docId,first);assert.equal(one.requirements.length,3)
 assert.equal(two.docId,second);assert.equal(two.requirements.length,0)
 assert.ok(imported.app.shell);assert.ok(saved.apps[imported.app.shell])
 assert.equal(JSON.parse(imported.app.block).docId,standaloneDoc.docId)
 await c.close()
 console.log('PASS two independent built-in analyses, sandbox, no duplicate New action, old import, hidden-app outer save')

 c=await context();page=await c.newPage();await page.goto(pathToFileURL(f).href)
 await page.getByText('Synthetic requirements one',{exact:true}).first().click()
 await slot(page).getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()
 assert.equal(await slot(page).locator('html').evaluate(()=>window.bento.doc.docId),first)
 assert.equal(await page.getByRole('button',{name:'Run this app',exact:true}).count(),0)
 const out=join(dir,'export.bento.html');await saveDownload(page,'Save as standalone file',out)
 assert.deepEqual(model(readFileSync(out,'utf8')),one)
 await page.getByText('Imported requirements',{exact:true}).first().click()
 await page.getByRole('button',{name:'Run this app'}).click()
 await slot(page).getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()
 assert.equal(await slot(page).locator('html').evaluate(()=>window.bento.doc.docId),standaloneDoc.docId)
 await page.goto(pathToFileURL(out).href)
 await page.getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>window.bento.doc.docId),first)
 await c.close()
 console.log('PASS offline fresh-browser reopen, original kept trust gate and standalone export round trip')
} finally {await browser.close();rmSync(dir,{recursive:true,force:true})}
