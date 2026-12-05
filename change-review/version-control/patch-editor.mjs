import fs from 'node:fs';
import path from 'node:path';
export function patchVersionSources(sources,terminal=false){
  const out={...sources},main="slides/src/main.ts",editor="slides/src/editor/editor.ts";
  function sub(p,a,b){if(out[p].split(a).length!==2)throw Error("Version-control upstream anchor drift: "+p+" "+a.slice(0,70));out[p]=out[p].replace(a,b);}
  out[main]="import { captureVersionHistory, installVersionControl, versionMode } from './version-panel'\n"+out[main];
  sub(main,"\ncapturePristine()\n","\ncaptureVersionHistory()\ncapturePristine()\n");
  sub(main,"function editorMode(doc: BentoDoc, docIsFresh = false) {",`function editorMode(doc: BentoDoc, docIsFresh = false) {
if (versionMode && doc.collab) {
  if (doc.collab.role && doc.collab.role !== 'writer') {
    dismissSplash()
    window.alert('A read-only collaboration copy cannot enter version-control mode.')
    return
  }
  if (!window.confirm('Open an isolated copy without live collaboration credentials? Save to a separate file to preserve the original shared document.')) {
    dismissSplash()
    return
  }
  doc = agentCopy(doc)
}`);
  sub(main,"const editor = new Editor(document.getElementById('app')!, store)","const editor = new Editor(document.getElementById('app')!, store, versionMode)");
  sub(main,"maybeShowReturnGate({ docIsFresh, fsAccess: canWriteInPlace(), canWrite: hostCan('write') })","if (!versionMode) maybeShowReturnGate({ docIsFresh, fsAccess: canWriteInPlace(), canWrite: hostCan('write') })");
  sub(main,"const session = new SyncSession(store)\neditor.connectSync(session)",`const session = versionMode ? undefined : new SyncSession(store)
if (session) editor.connectSync(session)
installVersionControl(store, () => editor.commitVersionControlEdit(), ${terminal?"stopLabFrames":"() => {}"})`);
  // Only editorMode uses these exact anchors, except stampInto, which occurs three times.
  if(out[main].split("session.stampInto(store.doc)").length!==4)throw Error("Unexpected stamp anchors");
  out[main]=out[main].replaceAll("session.stampInto(store.doc)","session?.stampInto(store.doc)");
  sub(main,"return session.actor","return session?.actor ?? 'isolated'");
  sub(main,"peers: () => session.peers(),","peers: () => session?.peers() ?? [],");
  sub(main,"flush: () => session.flush(),","flush: () => session?.flush(),");
  sub(main,"transports: () => session.transportKinds,","transports: () => session?.transportKinds ?? [],");
  sub(main,"if (started) void startSharing(session, store)","if (started && session) void startSharing(session, store)");
  sub(main,"const started = store.doc.collab?.role !== 'audience'","const started = !!session && store.doc.collab?.role !== 'audience'");
  sub(main,"unshare: () => stopSharing(session, store),","unshare: () => { if (session) stopSharing(session, store) },");
  sub(editor,"    private store: Store,\n  ) {","    private store: Store,\n    private isolatedVersions = false,\n  ) {");
  sub(editor,"  /** wire the live-collaboration session (avatars, remote selections, relay) */","  commitVersionControlEdit() { this.canvas.commitTextEdit() }\n\n  /** wire the live-collaboration session (avatars, remote selections, relay) */");
  sub(editor,"    this.wireAutosave()","    if (!this.isolatedVersions) this.wireAutosave()");
  sub(editor,"    this.shareB = btn(ICONS.share, t('Share'), () => {","    this.shareB = btn(ICONS.share, t('Share'), () => {\n      if (this.isolatedVersions) { window.alert('Live sharing is disabled in isolated version-control mode.'); return }");
  sub(editor,"  private async openVersionHistory() {","  private async openVersionHistory() {\n    if (this.isolatedVersions) { window.alert('Use the Versions panel for isolated branch history.'); return }");
  sub(editor,"if (!isBodySealed()) { void putRecovery(doc); void addVersion(doc); this.lastVersionAt = Date.now() }","if (!this.isolatedVersions && !isBodySealed()) { void putRecovery(doc); void addVersion(doc); this.lastVersionAt = Date.now() }");
  return out;
}
const [root,profile]=process.argv.slice(2);
if(!root||!['offline','terminal'].includes(profile))throw Error('Usage: patch-editor.mjs checkout profile');
const files=['slides/src/main.ts','slides/src/editor/editor.ts'];
const out=patchVersionSources(Object.fromEntries(files.map(p=>[p,fs.readFileSync(path.join(root,p),'utf8')])),profile==='terminal');
for(const p of files)fs.writeFileSync(path.join(root,p),out[p]);
const dest=path.join(root,'slides/src/version-control');fs.mkdirSync(dest,{recursive:true});
for(const file of ['core.mjs','core.d.mts','bento-model.mjs','bento-model.d.mts','workspace.mjs','workspace.d.mts','embedded-history.mjs','embedded-history.d.mts'])fs.copyFileSync(new URL('./'+file,import.meta.url),path.join(dest,file));
fs.copyFileSync(new URL('./version-panel.ts',import.meta.url),path.join(root,'slides/src/version-panel.ts'));
