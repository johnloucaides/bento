import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {execFileSync} from 'node:child_process';import {convert,assemble} from './converter.mjs';
const [input,shellFile,output,id,localPin]=process.argv.slice(2);
if(!input||!shellFile||!output||!id||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw Error('Usage: node bento-tools/build.mjs slides.md approved-shell.html output.bento.html stable-document-uuid');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const pin=JSON.parse(fs.readFileSync(localPin??new URL('./upstream.json',import.meta.url),'utf8'));
if(pin.version!=='v1.3.0'||! /^[a-f0-9]{64}$/.test(pin.sha256))throw Error('Invalid shell pin');
const shell=fs.readFileSync(shellFile);if(hash(shell)!==pin.sha256)throw Error('Shell digest mismatch');
const root=fs.realpathSync(path.dirname(input)),source=fs.realpathSync(input);
if(!source.startsWith(root+path.sep)||fs.statSync(source).size>8*1024*1024)throw Error('Input outside project or too large');
const ast=JSON.parse(execFileSync('pandoc',['--sandbox','--from=markdown','--to=json',source],{cwd:root,maxBuffer:32*1024*1024,timeout:30000}));
let bytes=0;const loadImage=src=>{if(typeof src!=='string'||/[:%?#]/.test(src)||path.isAbsolute(src))throw Error('Only plain relative image paths');const p=fs.realpathSync(path.resolve(root,src));if(!p.startsWith(root+path.sep)||!fs.statSync(p).isFile())throw Error('Image outside project');const size=fs.statSync(p).size;if(size>8*1024*1024||(bytes+=size)>32*1024*1024)throw Error('Asset budget exceeded');const b=fs.readFileSync(p);let mime;if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mime='image/png';else if(b[0]===255&&b[1]===216&&b[2]===255)mime='image/jpeg';else throw Error('Only PNG/JPEG supported');return {key:hash(b),data:'data:'+mime+';base64,'+b.toString('base64')};};
const {doc,diagnostics}=convert(ast,{docId:id,title:path.basename(input,path.extname(input)),loadImage,enableLab:pin.profile==='terminal'});
// Validate against the vendored schema from the exact pinned Bento release.
execFileSync('python3',['-c','import sys,json,jsonschema; schema=json.load(open(sys.argv[1])); jsonschema.validate(json.load(sys.stdin),schema)',new URL('./schema/slides.json',import.meta.url).pathname],{input:JSON.stringify(doc),timeout:30000,maxBuffer:1024*1024});
const html=assemble(shell.toString('utf8'),doc);fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,html,{flag:'wx'});fs.writeFileSync(output+'.report.json',JSON.stringify({shellSha256:hash(shell),shellProfile:localPin?'locally pinned (not qualified)':'upstream stock (not qualified)',htmlSha256:hash(html),slideCount:doc.slides.length,diagnostics,browserQualification:'NOT TESTED',offlineQualification:'NOT TESTED'},null,2),{flag:'wx'});console.log(output);
