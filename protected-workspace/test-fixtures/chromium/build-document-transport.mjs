// Build a separate synthetic extension, never the installed app.
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,writeFileSync,copyFileSync,rmSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../../..')
if(process.argv.length!==3)throw Error('usage: build-document-transport.mjs NEW_OUTPUT_DIRECTORY')
const out=resolve(process.argv[2]);if(existsSync(out))throw Error('output must not exist')
mkdirSync(out)
try{
 const sources=['protected-fixture-bootstrap','protected-chromium-port','protected-graphical-scope','protected-stream-channel','protected-document'].map(x=>'slides/src/'+x+'.ts')
 execFileSync(join(root,'slides/node_modules/.bin/tsc'),['--strict','--noUnusedLocals','--noUnusedParameters','--target','ES2022','--module','ESNext','--moduleResolution','bundler','--rewriteRelativeImportExtensions','--rootDir','.','--outDir',out,...sources,'type/src/protected-review-channel.ts','type/src/protected-type.ts'],{cwd:root,stdio:'inherit'})
 copyFileSync(join(here,'document-transport-smoke.js'),join(out,'transport.js'))
 writeFileSync(join(out,'transport.html'),'<!doctype html><html><head><meta charset="utf-8"><title>Synthetic document transport</title></head><body><output id="result">RUNNING</output><script type="module" src="transport.js"></script></body></html>\n')
 writeFileSync(join(out,'manifest.json'),JSON.stringify({manifest_version:3,name:'Bento synthetic document transport qualification',version:'0.0.1',permissions:['nativeMessaging'],content_security_policy:{extension_pages:"default-src 'none'; script-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"}})+'\n')
}catch(e){rmSync(out,{recursive:true,force:true});throw e}
