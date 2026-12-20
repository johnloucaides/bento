// Explicit host entry; not imported by the standalone main.ts.
// Host must establish and independently enforce the workspace compartment
// before invoking this entry, and destroy it on close or revocation.
import { defaultText, defaultShape } from './model'
import { openProtectedSlides } from './protected-slides'
import { mountProtectedEditor, type EditorLabels } from './protected-editor'
import { mountProtectedCanvas, type CanvasLabels } from './protected-canvas'
import { mountProtectedPresentation, type PresentationLabels } from './protected-presentation'
import type { WorkspaceChannel } from './protected-document'

export async function openProtectedEditor(root: HTMLElement, channel: WorkspaceChannel, labels: EditorLabels, canvasLabels?: CanvasLabels, presentationLabels?: PresentationLabels) {
  root.replaceChildren()
  const session = await openProtectedSlides(channel)
  try {
    return mountProtectedEditor(root, session, labels, 2500,
      canvasLabels || presentationLabels ? (target, ctx) => {
        const canvasRoot=target.ownerDocument.createElement('section')
        const showRoot=target.ownerDocument.createElement('section')
        target.replaceChildren(canvasRoot,showRoot)
        const canvas=canvasLabels ? mountProtectedCanvas(canvasRoot,ctx,canvasLabels,{text:()=>defaultText(),shape:()=>defaultShape('rect')}) : undefined
        const show=presentationLabels ? mountProtectedPresentation(showRoot,ctx.doc,ctx.index,presentationLabels,active=>{canvasRoot.hidden=active}) : undefined
        return {refresh(){show?.refresh();canvas?.refresh()},close(){show?.close();canvas?.close();target.replaceChildren()}}
      } : undefined)
  } catch (err) {
    root.replaceChildren()
    try { await session.close() } catch { /* retain original mount failure */ }
    throw err
  }
}
