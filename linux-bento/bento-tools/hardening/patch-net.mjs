import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
export function hardenNet(s){
 function replace(old,next){if(s.split(old).length!==2)throw Error("Pinned upstream network source changed: "+old.slice(0,60));s=s.replace(old,next);}
 replace("let sessionOffline: boolean | null = null","let sessionOffline: boolean | null = true");
 replace("sessionOffline = on\n  const stuck = lsSet('bento-offline', on ? 'on' : 'off')\n  if (on) enforceOffline()\n  return stuck","sessionOffline = true\n  lsSet('bento-offline', 'on')\n  enforceOffline()\n  return on");
 replace("sessionOffline = e.newValue === 'on'","sessionOffline = true");
 replace("if (/^(data|blob|asset|file):/i.test(s)) return false","if (/^(data|blob|asset):/i.test(s)) return false\n  return true // offline profile forbids relative and local-file loads\n  /*");
 replace("return false // unparseable is not a URL a browser will reach either\n  }\n}","return false // unparseable is not a URL a browser will reach either\n  }\n  */\n}");
 return s;
}
const root=process.argv[2];if(!root)throw Error('Usage: node patch-net.mjs upstream-checkout');
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
if(git('rev-parse','HEAD')!=='aa5b6405a9c4e61964825abd2071f6aa3c35e2f1'||git('status','--porcelain'))throw Error('Expected clean pinned fork checkout');
const file=path.join(root,'kernel/src/net.ts');fs.writeFileSync(file,hardenNet(fs.readFileSync(file,'utf8')));
