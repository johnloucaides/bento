// Synthetic extension build; intentionally no Vite, dependency installation,
// generated standalone artifacts, private credentials or production manifest.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../../..')
if(process.argv.length!==3)throw Error('usage: build-real-catalog.mjs NEW_OUTPUT_DIRECTORY')
const out=resolve(process.argv[2]);if(existsSync(out))throw Error('output must not exist')
mkdirSync(out,{recursive:false})
try {
  execFileSync(process.env.TSC||'tsc',['--strict','--noUnusedLocals','--noUnusedParameters','--target','ES2022','--module','ES2022','--moduleResolution','bundler','--rootDir',repo,'--outDir',out,join(here,'real-catalog.ts')],{stdio:'inherit'})
  // Only one runtime dependency has an extensionless import. Fail if the
  // known emitted line changes rather than silently emitting an unusable URL.
  const view=join(out,'slides/src/protected-library-view.js'), js=readFileSync(view,'utf8')
  const needle="from './protected-library'";if(js.split(needle).length!==2)throw Error('catalog view import changed')
  writeFileSync(view,js.replace(needle,"from './protected-library.js'"))
  // Type-only dependencies are not needed at runtime and are not shipped.
  for(const name of ['protected-document','protected-inspector'])rmSync(join(out,'slides/src',name+'.js'))
  for(const [from,to] of [['real-catalog.html','index.html'],['catalog.css','catalog.css'],['manifest.json','manifest.json']])copyFileSync(join(here,from),join(out,to))
} catch(e) { rmSync(out,{recursive:true,force:true});throw e }
