// Separate synthetic extension build target; use locked slides dependencies.
// Never build or modify the ordinary single-file shell here.
import {build} from 'vite'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=dirname(fileURLToPath(import.meta.url))
if(process.argv.length!==3)throw Error('usage: build-protected-qualification.mjs NEW_OUTPUT_DIRECTORY')
const out=resolve(process.argv[2]);if(existsSync(out))throw Error('output must not exist')
mkdirSync(out)
try{
 execFileSync(join(root,'node_modules/.bin/tsc'),['-b'],{cwd:root,stdio:'inherit'})
 const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
 await build({configFile:false,root,base:'./',publicDir:false,define:{__APP_VERSION__:JSON.stringify(pkg.version),__BENTO_TEST_SEAL__:'false'},build:{outDir:out,emptyOutDir:false,modulePreload:false,rollupOptions:{input:join(root,'protected-qualification.html')}}})
 if(!existsSync(join(out,'protected-qualification.html')))throw Error('missing qualification entry')
 // Inline styles are required by existing renderer geometry; script remains
 // local only. This CSP is not a substitute for independent host confinement.
 const manifest={manifest_version:3,name:'bento synthetic graphical qualification',version:'0.0.1',permissions:['nativeMessaging'],content_security_policy:{extension_pages:"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"}}
 writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest)+'\n')
}catch(e){rmSync(out,{recursive:true,force:true});throw e}
