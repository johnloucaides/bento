// Explicit host entry; not imported by the standalone main.ts.
// Host must establish and independently enforce the workspace compartment
// before invoking this entry, and destroy it on close or revocation.
import { openProtectedSlides } from './protected-slides'
import { mountProtectedEditor, type EditorLabels } from './protected-editor'
import { mountProtectedCanvas, type CanvasLabels } from './protected-canvas'
import type { WorkspaceChannel } from './protected-document'

export async function openProtectedEditor(root: HTMLElement, channel: WorkspaceChannel, labels: EditorLabels, canvasLabels?: CanvasLabels) {
  root.replaceChildren()
  const session = await openProtectedSlides(channel)
  try {
    return mountProtectedEditor(root, session, labels, 2500,
      canvasLabels ? (target, ctx) => mountProtectedCanvas(target, ctx, canvasLabels) : undefined)
  } catch (err) {
    root.replaceChildren()
    try { await session.close() } catch { /* retain original mount failure */ }
    throw err
  }
}
