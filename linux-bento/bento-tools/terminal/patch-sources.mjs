import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
export function patchSources(sources){
 const out={...sources};
 function sub(path,old,next){if(out[path].split(old).length!==2)throw Error("Upstream anchor drift: "+path);out[path]=out[path].replace(old,next);}
 out["slides/src/render.ts"]="import { mountLabControl } from './lab-extension'\n"+out["slides/src/render.ts"];
 sub("slides/src/render.ts","if (!opts.svgAsImage && opts.liveMedia && liveFrameAllowed(el)) node.appendChild(liveFrame(el, opts))","if (!opts.svgAsImage && opts.liveMedia && el.app === 'bento/linux-lab') mountLabControl(node, el)\n      else if (!opts.svgAsImage && opts.liveMedia && liveFrameAllowed(el)) node.appendChild(liveFrame(el, opts))");
 sub("slides/src/present.ts","import { applyElementFrame,","import { stopLabFrames, floatingLabButton, isLabElement } from './lab-extension'\nimport { applyElementFrame,");
 sub("slides/src/present.ts","const currentSection = () => deck.getCurrentSlide() as HTMLElement | null","const currentSection = () => deck.getCurrentSlide() as HTMLElement | null\n  stopLabFrames()\n  const refreshLab = floatingLabButton(overlay, () => doc.slides[deck.getIndices().h]?.elements.find(isLabElement))")
 sub("slides/src/present.ts","deck.initialize().then(() => {","deck.initialize().then(() => {\n    queueMicrotask(refreshLab)")
 sub("slides/src/present.ts","pauseMediaIn(slidesEl) // stop any playing clip before teardown","stopLabFrames()\n    pauseMediaIn(slidesEl) // stop any playing clip before teardown");
 sub("slides/src/present.ts","if (!to) return\n    const fromIdx","if (!to) return\n    stopLabFrames()\n    refreshLab()\n    const fromIdx");
 sub("slides/src/present.ts","else resetLaserPointer()\n  }\n  document.addEventListener('visibilitychange', onVisibility)","else { resetLaserPointer(); stopLabFrames() }\n  }\n  document.addEventListener('visibilitychange', onVisibility)");
 out["slides/src/main.ts"]="import { floatingLabButton, isLabElement, stopLabFrames } from './lab-extension'\n"+out["slides/src/main.ts"];
 sub("slides/src/main.ts","const editor = new Editor(document.getElementById('app')!, store)","const editor = new Editor(document.getElementById('app')!, store)\nconst refreshEditorLab = floatingLabButton(document.getElementById('app')!, () => document.querySelector('.bento-present-overlay') ? undefined : store.slide.elements.find(isLabElement))\nstore.on('current', () => { stopLabFrames(); refreshEditorLab() })\nstore.on('doc', refreshEditorLab)\nconst labViewObserver = new MutationObserver(refreshEditorLab)\nlabViewObserver.observe(document.body, {childList:true})")
 out["slides/src/editor/editor.ts"]="import { makeLabElement, configureLab, isLabElement } from '../lab-extension'\n"+out["slides/src/editor/editor.ts"];
 sub("slides/src/editor/editor.ts","const commentB = tool('comment',","insert.appendChild(btn('>_', 'Linux lab', () => {\n      if (this.store.readOnly) return\n      const el = makeLabElement(uid('lab'), this.store.doc.size.width, this.store.doc.size.height)\n      this.store.commit(() => this.store.slide.elements.push(el))\n      this.store.select([el.id])\n    }, 'Insert an offline Linux lab'))\n    insert.appendChild(btn('>_', 'Linux config', () => {\n      if (this.store.readOnly) return\n      const el = this.store.selectedElements.find(isLabElement) ?? this.store.slide.elements.find(isLabElement)\n      if (!el) { window.alert('Insert a Linux lab on this slide first.'); return }\n      const slideId = this.store.slide.id\n      configureLab(el, config => {\n        if (this.store.readOnly || this.store.slide.id !== slideId) throw Error('Slide changed or read-only')\n        const target = this.store.slide.elements.find(x => x.id === el.id)\n        if (!target || !isLabElement(target)) throw Error('Linux lab was removed')\n        this.store.commit(() => { target.doc = config })\n      })\n    }, 'Configure offline dependencies and first-use setup'))\n    const commentB = tool('comment',");
 return out;
}
const [root,frame]=process.argv.slice(2);if(!root||!frame)throw Error('Usage: node patch-sources.mjs upstream-checkout generated-frame.html');
const paths=['slides/src/render.ts','slides/src/present.ts','slides/src/editor/editor.ts','slides/src/main.ts'];
const sources=Object.fromEntries(paths.map(p=>[p,fs.readFileSync(path.join(root,p),'utf8')]));
const out=patchSources(sources);
const bytes=fs.readFileSync(frame);const expected=fs.readFileSync(frame+'.sha256','utf8').trim();if(!/^[a-f0-9]{64}$/.test(expected)||crypto.createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Frame digest mismatch');const html=bytes.toString('utf8');if(html.length>150*1024*1024)throw Error('Lab frame too large');
for(const p of paths)fs.writeFileSync(path.join(root,p),out[p]);
fs.copyFileSync(new URL('./lab-extension.ts',import.meta.url),path.join(root,'slides/src/lab-extension.ts'));
for(const f of ['lab-config.mjs','lab-config.d.mts','lab-downloads.mjs','lab-downloads.d.mts','lab-codec.mjs'])fs.copyFileSync(new URL('./'+f,import.meta.url),path.join(root,'slides/src',f));
fs.writeFileSync(path.join(root,'slides/src/lab-frame.generated.ts'),'export const LAB_FRAME = '+JSON.stringify(html)+';\n');

const downloads=JSON.parse(fs.readFileSync(frame+'.downloads.json','utf8'));fs.writeFileSync(path.join(root,'slides/src/lab-downloads.generated.ts'),'export const DOWNLOADS = '+JSON.stringify(downloads)+';\n');
