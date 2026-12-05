// Opt-in isolated document version-control panel. No raw imported HTML is rendered.
import type { BentoDoc } from './model'
import type { Store } from './store'
import { agentCopy } from './envelope'
import { parseDocInputReport } from './compactload'
import { isBodySealed, previewIsSafe, downloadFile, embeddedDocBlock } from './save'
import { serializeFile as serializeExact } from '../../kernel/src/save.ts'
import { HISTORY_ID, HISTORY_TYPE, embedHistory } from './version-control/embedded-history.mjs'
import { buildSlidePreview } from './preview'
import { canonical } from './version-control/core.mjs'
import { encodeDocument, type Review, type Decisions } from './version-control/bento-model.mjs'
import { makeWorkspace } from './version-control/workspace.mjs'

export let versionMode = location.hash === '#version-control'
let embeddedHistory: string|undefined
let embeddedHistoryError = ''
// Called before pristine capture: no ordinary save, player export or encrypted
// serialization can inherit historical plaintext from the original shell.
export function captureVersionHistory(){
  const blocks=Array.from(document.querySelectorAll('script[type="'+HISTORY_TYPE+'"], script[id="'+HISTORY_ID+'"]'))
  if(blocks.length){
    const block=blocks[0]
    const body=block.textContent??''
    if(blocks.length===1&&block.id===HISTORY_ID&&block.getAttribute('type')===HISTORY_TYPE&&body.length<=64*1024*1024){
      embeddedHistory=body
      if(location.hash!=='#present')versionMode=true
    }else embeddedHistoryError='Invalid or oversized embedded history; ignored.'
    for(const el of blocks)el.remove()
  }
}
export function installVersionControl(store: Store, flushEdit: () => void, stopLab: () => void) {
  const root = document.createElement('button')
  root.type = 'button'
  root.textContent = versionMode ? '⑂ Versions' : '⑂ Version control'
  root.dataset.bentoVersions = 'true'
  root.style.cssText = 'position:fixed;right:18px;top:76px;z-index:1000;padding:8px 12px;border-radius:8px;border:1px solid #8496a0;background:#20323c;color:#fff;font:14px system-ui'
  document.body.append(root)
  const update=()=>{root.hidden=!!document.querySelector('.bento-present-overlay')||store.readOnly}
  new MutationObserver(update).observe(document.body,{childList:true});store.on('doc',update);update()
  if (!versionMode) {
    root.addEventListener('click', () => {
      flushEdit()
      if (store.dirty) { window.alert('Save your edits first, then reopen the saved deck in version-control mode.'); return }
      if (window.confirm('Reload this document in isolated version-control mode? Save any work first.')) {
        location.hash = '#version-control'; location.reload()
      }
    })
    return
  }
  const snapshot = () => agentCopy(store.doc)
  const identity = store.doc.docId
  const validate = (raw: unknown) => {
    const parsed = parseDocInputReport(JSON.stringify(raw), { fit: false })
    if (!parsed || parsed.report.compact || parsed.report.dropped.length) throw Error('Bento rejected fields in this document. Review the original document before versioning.')
    if (canonical(encodeDocument(parsed.doc)) !== canonical(encodeDocument(raw))) throw Error('Bento would normalize this snapshot; refusing a lossy change.')
  }
  const workspace = makeWorkspace(undefined, validate)
  const dialog = document.createElement('dialog')
  dialog.dataset.bentoVersionPanel = 'true'
  dialog.style.cssText = 'width:min(850px,90vw);max-height:85vh;overflow:auto;background:#16252e;color:#f2f6f8;border:1px solid #8496a0;border-radius:12px;padding:20px;font:15px system-ui'
  const heading = document.createElement('h2'); heading.textContent = 'Document version control'
  const note = document.createElement('p')
  note.textContent = 'Offline isolated mode. Automatic recovery and live sharing are disabled. Use Save HTML with history for a portable working copy, or export a separate history file. Ordinary saves deliberately omit history. Linux changes are data only; nothing runs during review.'
  const status = document.createElement('p'); status.setAttribute('role','status'); status.textContent=embeddedHistoryError
  const area = document.createElement('div')
  const close = document.createElement('button'); close.textContent = 'Back to editor'
  dialog.append(heading,note,status,area,close); document.body.append(dialog)
  let busy = false, proposal: Review | undefined, decisions: Decisions = {}
  function current() {
    if (store.readOnly || store.doc.readonly || store.doc.collab || store.doc.docId !== identity) throw Error('Document changed or is no longer isolated; reopen in version-control mode.')
    return snapshot()
  }
  function apply(raw: unknown) {
    validate(raw); current(); stopLab()
    store.replaceDoc(raw as BentoDoc)
  }
  function button(label: string, action: () => void | Promise<void>) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label
    b.style.cssText = 'margin:3px;padding:7px;color:#eef6fa;background:#29434f;border:1px solid #8496a0;border-radius:5px;cursor:pointer'
    b.addEventListener('click', () => { void run(action) }); return b
  }
  function promptText(label: string, initial = '') {
    const result = window.prompt(label, initial)
    return result?.trim() || undefined
  }
  async function run(action: () => void | Promise<void>) {
    if (busy) return
    busy = true; area.inert = true; close.disabled = true
    try { current(); await action(); status.textContent = 'Ready.' }
    catch (e) { status.textContent = e instanceof Error ? e.message : String(e) }
    finally { busy = false; area.inert = false; close.disabled = false; render() }
  }
  function select(values: string[], selected?: string) {
    const s = document.createElement('select')
    s.style.cssText = 'padding:6px;margin:4px'
    for (const value of values) { const o=document.createElement('option');o.value=value;o.textContent=value;s.append(o) }
    if (selected) s.value=selected
    return s
  }
  function paragraph(value: string) { const p=document.createElement('p');p.textContent=value;return p }
  function download(value: unknown, filename = 'bento-history.json') {
    if (isBodySealed()) throw Error('Plain history export is disabled for encrypted or sealed decks.')
    if (!window.confirm('History includes prior and deleted content. Export an unencrypted history or proposal file?')) return
    const blob = new Blob([canonical(value)], {type:'application/json'})
    const url = URL.createObjectURL(blob), a=document.createElement('a')
    a.href=url; a.download=filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  function importer() {
    const input=document.createElement('input');input.type='file';input.accept='.json,application/json';input.hidden=true
    input.addEventListener('change',()=>{const file=input.files?.[0];if(!file)return;void run(async()=>{
      if (isBodySealed()) throw Error('Plain history import is disabled for encrypted or sealed decks.')
      if (file.size>64*1024*1024) throw Error('History file exceeds 64 MiB.')
      await workspace.importWorkspace(JSON.parse(await file.text()),current())
    })})
    const pick=document.createElement('button');pick.type='button';pick.textContent='Import matching history'
    pick.addEventListener('click',()=>{if(isBodySealed()){status.textContent='Plain history import is disabled for encrypted or sealed decks.';return}input.click()})
    area.append(input,pick)
  }
  function render() {
    area.replaceChildren()
    try {
      const active=workspace.active()
      if (!active) {
        area.append(button('Initialize main branch',async()=>{await workspace.init(current())}))
        if(embeddedHistory!==undefined)area.append(button('Open embedded history',async()=>{
          if(isBodySealed())throw Error('Plain embedded history is disabled for encrypted or sealed decks.')
          await workspace.importWorkspace(JSON.parse(embeddedHistory!),current())
          embeddedHistory=undefined
        }))
        importer();return
      }
      const names=Object.keys(workspace.branches()), dirty=workspace.dirty(current())
      area.append(paragraph('Active branch: '+active+(dirty?' • uncommitted changes':' • committed')))
      const branches=select(names,active); branches.setAttribute('aria-label','Checkout branch')
      area.append(branches,button('Checkout',()=>{
        if(branches.value===active)return
        const discard=dirty&&window.confirm('Discard uncommitted changes?')
        if(dirty&&!discard)return
        apply(workspace.checkout(branches.value,current(),{discard}));proposal=undefined
      }),button('New branch',()=>{
        const name=promptText('Branch name');if(!name)return
        workspace.createBranch(name,current());apply(workspace.checkout(name,current()));proposal=undefined
      }),button('Commit',async()=>{
        const msg=promptText('Commit message');if(!msg)return
        await workspace.commit(current(),msg);proposal=undefined
      }),button('Export history',()=>download(workspace.exportWorkspace(current()))),button('Save HTML with history',()=>{
        if(isBodySealed())throw Error('Plain embedded history is disabled for encrypted or sealed decks.')
        const doc=current(),archive=workspace.exportWorkspace(doc)
        if(!window.confirm('Save a plaintext working copy including all branch history and deleted content? Use normal Save for a history-free deck.'))return
        // Exact snapshot, without asset pruning or font normalization that would break history matching.
        const html=serializeExact(doc),body=embeddedDocBlock(html)
        if(!body||canonical(encodeDocument(JSON.parse(body)))!==canonical(encodeDocument(doc)))throw Error('Serialized document does not match the committed snapshot.')
        downloadFile(embedHistory(html,archive),'bento-versioned.bento.html')
      }))
      const proposalFile=document.createElement('input');proposalFile.type='file';proposalFile.accept='.json,application/json';proposalFile.hidden=true
      proposalFile.addEventListener('change',()=>{const file=proposalFile.files?.[0];if(!file)return;void run(async()=>{
        if(isBodySealed())throw Error('Plain proposal import is disabled for encrypted or sealed decks.')
        if(file.size>64*1024*1024)throw Error('Proposal exceeds 64 MiB.')
        const name=promptText('Name for imported review branch','incoming-review');if(!name)return
        await workspace.importProposal(JSON.parse(await file.text()),name,current())
        proposal=workspace.review(name,current());decisions={}
      })})
      const pickProposal=document.createElement('button');pickProposal.type='button';pickProposal.textContent='Import pull request'
      pickProposal.addEventListener('click',()=>{if(isBodySealed()){status.textContent='Plain proposal import is disabled for encrypted or sealed decks.';return}proposalFile.click()})
      area.append(button('Export active branch as pull request',()=>download(workspace.exportProposal(active,current()),'bento-pull-request.json')),proposalFile,pickProposal)
      const history=workspace.history()
      const historyHeading=document.createElement('h3');historyHeading.textContent='History';area.append(historyHeading)
      for(const commit of history.slice(0,30)){
        const row=paragraph(commit.id.slice(0,10)+' — '+commit.message)
        row.append(button('Restore',async()=>{
          if(!window.confirm('Restore this commit as a new commit on '+active+'?'))return
          apply(await workspace.restore(commit.id,current(),'Restore '+commit.id.slice(0,10)));proposal=undefined
        }));area.append(row)
      }
      const candidates=names.filter(n=>n!==active)
      if(candidates.length){
        const source=select(candidates);source.setAttribute('aria-label','Proposed branch')
        area.append(source,button('Review proposed branch',()=>{proposal=workspace.review(source.value,current());decisions={}}))
      }
      if(proposal){
        const p=proposal
        area.append(paragraph('Review '+p.source+' → '+p.target+' ('+p.changes.length+' changes)'))
        if(!p.changes.length)area.append(paragraph('No proposed changes.'))
        const visual=document.createElement('section')
        visual.dataset.versionVisual='true'
        const docs=workspace.reviewDocuments(p,current()) as {target:BentoDoc;source:BentoDoc}
        const slides=new Map<string,string>()
        for(const deck of [docs.target,docs.source])for(const slide of deck.slides)slides.set(slide.id,slide.name||slide.id)
        const slideSelect=select([...slides.keys()])
        slideSelect.setAttribute('aria-label','Slide to compare')
        for(const option of Array.from(slideSelect.options))option.textContent=slides.get(option.value)??option.value
        const pair=document.createElement('div');pair.style.cssText='display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px'
        function showComparison(){
          pair.replaceChildren()
          for(const [label,deck] of [['Current',docs.target],['Proposed',docs.source]] as const){
            const side=document.createElement('div');side.append(paragraph(label))
            const slide=deck.slides.find(s=>s.id===slideSelect.value)
            if(!slide){side.append(paragraph('Slide absent'));pair.append(side);continue}
            // Reuse the pinned static renderer, never its live media or lab controls.
            const staticDeck={...deck,slides:[slide]}
            const preview=buildSlidePreview(staticDeck)
            if(!preview||!previewIsSafe(preview.outerHTML)){side.append(paragraph('Static preview unavailable'));pair.append(side);continue}
            const frame=document.createElement('iframe');frame.title=label+' slide preview'
            frame.setAttribute('sandbox','');frame.referrerPolicy='no-referrer'
            frame.style.cssText='width:100%;border:1px solid #8496a0;aspect-ratio:'+deck.size.width+'/'+deck.size.height
            // The preview is also isolated by CSP and has no scripts, navigation or network.
            frame.srcdoc='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'+preview.outerHTML
            side.append(frame);pair.append(side)
          }
        }
        const show=document.createElement('button');show.type='button';show.textContent='Compare slides visually'
        show.addEventListener('click',()=>{try{showComparison()}catch(e){status.textContent=String(e)}})
        slideSelect.addEventListener('change',()=>pair.replaceChildren())
        visual.append(paragraph('Static slide comparison (media placeholders and fallback fonts may differ; page numbers are approximate).'),slideSelect,show,pair)
        area.append(visual)

        for(const change of p.changes){
          const field=document.createElement('fieldset')
          const title=document.createElement('legend');title.textContent=change.path.join(' / ')||'Document';field.append(title)
          if(change.conflict)field.append(paragraph('Conflict: both branches changed this field.'))
          const containsLab=(v:unknown):boolean=>{
            if(!v||typeof v!=='object')return false
            const obj=v as Record<string,unknown>
            return obj.app==='bento/linux-lab'||obj.format==='bento/linux-lab'||Object.values(obj).some(containsLab)
          }
          if(change.path.some(k=>['doc','setup','dependencies','downloaded','packages','distro'].includes(k))||containsLab(change.source)||containsLab(change.target))field.append(paragraph('Linux/executable configuration: review before running.'))
          const preview=(value:unknown)=>{const text=JSON.stringify(value,null,2)??'(absent)';return text.length>16000?text.slice(0,16000)+' … [truncated; reject until independently reviewed]':text}
          const before=document.createElement('pre');before.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto';before.textContent='Current: '+preview(change.target)
          const after=before.cloneNode() as HTMLElement;after.textContent='Proposed: '+preview(change.source)
          field.append(before,after)
          const choice=select(['pending','accept','reject'],decisions[change.id]??'pending');choice.setAttribute('aria-label','Decision for '+title.textContent)
          // Large content is not silently approved from a truncated preview.
          const accept=choice.querySelector<HTMLOptionElement>('option[value="accept"]')
          if(accept&&(JSON.stringify(change.source).length>16000||JSON.stringify(change.target).length>16000))accept.disabled=true
          choice.addEventListener('change',()=>{if(choice.value==='pending')delete decisions[change.id];else if(choice.value==='reject'||(choice.value==='accept'&&!accept?.disabled))decisions[change.id]=choice.value;else delete decisions[change.id]})
          field.append(choice);area.append(field)
        }
        if(p.changes.length)area.append(button('Merge selected changes',async()=>{
          if(!window.confirm('Apply selected changes to '+active+'?'))return
          const msg=promptText('Merge commit message','Merge '+p.source);if(!msg)return
          apply(await workspace.merge(p,decisions,current(),msg));proposal=undefined
        }))
      }
    } catch(e) {status.textContent=String(e)}
  }
  close.addEventListener('click',()=>{if(!busy)dialog.close()})
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
  root.addEventListener('click',()=>{flushEdit();render();dialog.showModal()})
}
