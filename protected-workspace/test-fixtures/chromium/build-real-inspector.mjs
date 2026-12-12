// Selected-source synthetic inspector build; full graphical build is separate.
import {execFileSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const here=dirname(fileURLToPath(import.meta.url)),repo=resolve(here,'../../..')
if(process.argv.length!==3)throw Error('usage: build-real-inspector.mjs NEW_OUTPUT_DIRECTORY')
const out=resolve(process.argv[2]);if(existsSync(out))throw Error('output must not exist');mkdirSync(out)
try{
 execFileSync(process.env.TSC||'tsc',['--strict','--noUnusedLocals','--noUnusedParameters','--target','ES2022','--module','ES2022','--moduleResolution','bundler','--rootDir',repo,'--outDir',out,join(here,'real-inspector.ts'),join(repo,'slides/src/protected-stream-channel.ts')],{stdio:'inherit'})
 const view=join(out,'slides/src/protected-inspector-view.js'),js=readFileSync(view,'utf8'),needle="from './protected-inspector'"
 if(js.split(needle).length!==2)throw Error('inspector import changed');writeFileSync(view,js.replace(needle,"from './protected-inspector.js'"))
 for(const [from,to] of [['real-inspector.html','index.html'],['catalog.css','catalog.css'],['manifest.json','manifest.json']])copyFileSync(join(here,from),join(out,to))
}catch(e){rmSync(out,{recursive:true,force:true});throw e}
