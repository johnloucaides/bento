// SPDX-License-Identifier: MIT
// Reusable Requirements Studio template: standalone and a kept workspace app.
// The actual template is committed with no project data; all work is synthetic.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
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
const check=async(page,name)=>{await page.getByRole('heading',{name,exact:true}).waitFor()}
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
 let f=join(dir,'standalone.bento.html');await saveDownload(page,'Save analysis',f)
 assert.equal(model(readFileSync(f,'utf8')).requirements.length,3)
 await c.close()
 c=await context();page=await c.newPage();await page.goto(pathToFileURL(shell).href)
 await page.getByRole('button',{name:'New… — page, journal, issue'}).click()
 const picker=page.waitForEvent('filechooser')
 await page.getByRole('menuitem',{name:'Import a Bento file…'}).click()
 await (await picker).setFiles(template)
 await page.getByRole('button',{name:'New requirements'}).click()
 await teaching(slot(page))
 await page.locator('.sp-apptitle:visible').fill('Synthetic requirements one')
 await page.locator('.sp-apptitle:visible').press('Enter')
 const first=await slot(page).locator('html').evaluate(()=>window.bento.doc.docId)
 await page.getByRole('button',{name:'New requirements'}).click()
 await slot(page).getByRole('button',{name:'Teaching example',exact:true}).waitFor()
 await page.locator('.sp-apptitle:visible').fill('Synthetic requirements two')
 await page.locator('.sp-apptitle:visible').press('Enter')
 const second=await slot(page).locator('html').evaluate(()=>window.bento.doc.docId)
 assert.notEqual(first,second)
 await slot(page).getByRole('button',{name:'Save analysis',exact:true}).click()
 await slot(page).getByText('Analysis saved. Save the outer workspace as well.',{exact:true}).waitFor()
 f=join(dir,'workspace.bento.html');await saveDownload(page,'Save (⌘S)',f)
 const saved=model(readFileSync(f,'utf8'))
 const one=JSON.parse(saved.pages.find(x=>x.title==='Synthetic requirements one').app.block)
 const two=JSON.parse(saved.pages.find(x=>x.title==='Synthetic requirements two').app.block)
 assert.equal(one.docId,first);assert.equal(one.requirements.length,3)
 assert.equal(two.docId,second);assert.equal(two.requirements.length,0)
 await c.close()
 c=await context();page=await c.newPage();await page.goto(pathToFileURL(f).href)
 await page.getByText('Synthetic requirements one',{exact:true}).first().click()
 await page.getByRole('button',{name:'Run this app'}).click()
 await slot(page).getByRole('heading',{name:'Protect confidential documents',exact:true}).waitFor()
 assert.equal(await slot(page).locator('html').evaluate(()=>window.bento.doc.docId),first)
 await c.close()
 console.log('PASS: blank template, standalone editing, kept-app import, independent docs, parent save and fresh browser reopen offline')
} finally {await browser.close();rmSync(dir,{recursive:true,force:true})}
