// Experimental host-mounted editor surface. No standalone boot, file picker,
// shell serializer, collaboration, clipboard API, or browser storage.
// This is not confinement: the host must isolate and destroy the renderer.
import type { SaveState } from './protected-document'

export interface EditorDoc {
  docId: string
  title: string
  slides: { id: string; notes: string }[]
}
export type HistoryDirection = 'undo' | 'redo'
export interface EditorSession<D extends EditorDoc> {
  store: { doc: D; dirty: boolean; readOnly: boolean; commit(change: () => void): void; canHistory?(direction: HistoryDirection): boolean; history?(direction: HistoryDirection): boolean; clearHistory?(): void }
  save(): Promise<SaveState>
  status(): SaveState
  close(): Promise<void>
}
export interface EditorExtensionContext<D extends EditorDoc> {
  doc: () => D; index: () => number; writable: () => boolean
  commit: (change: () => void) => void; changed: () => void
}
export type EditorExtension<D extends EditorDoc> = (root: HTMLElement, ctx: EditorExtensionContext<D>) => { refresh(): void; close(): void }
export type SlideAction = 'add' | 'duplicate' | 'delete' | 'up' | 'down'
export interface SlideControls {
  index(): number; writable(): boolean; navigate(index: number): void; manage(action: SlideAction): boolean
  canHistory(direction: HistoryDirection): boolean; history(direction: HistoryDirection): boolean
  canPresent(): boolean; setPlayback(active: boolean): boolean
}
export interface EditorLabels {
  title: string; notes: string; slide: string; save: string; close: string
  previous: string; next: string; readOnly: string; saving: string
  states: Record<SaveState, string>
}

// A failed/uncertain save requires explicit retry. Successful saves with newer
// edits schedule another pass; continuous typing coalesces into one snapshot.
// No asynchronous completion may reschedule work after close.
export function createProtectedAutosave(session: Pick<EditorSession<EditorDoc>, 'save' | 'status' | 'close'>,
  report: (state: SaveState | 'saving') => void, delay = 2500) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<SaveState> | undefined
  let closed = false
  const cancel = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined }
  const changed = () => {
    if (closed) return
    const state = session.status()
    if (state === 'conflict' || state === 'denied' || state === 'closed' || state === 'retry') { report(state); return }
    if (running) return
    cancel(); report('dirty')
    timer = setTimeout(() => { timer = undefined; void save() }, delay)
  }
  const save = (): Promise<SaveState> => {
    if (closed) return Promise.resolve('closed')
    if (running) return running
    cancel(); report('saving')
    running = Promise.resolve().then(() => closed ? 'closed' as const : session.save()).catch(() => 'retry' as const).then(state => {
      running = undefined
      if (closed) return 'closed'
      report(state)
      if (state === 'dirty') changed()
      return state
    })
    return running
  }
  const close = async () => {
    if (closed) return
    closed = true; cancel(); report('closed'); await session.close()
  }
  return { changed, save, close }
}

// Limited first surface: title and speaker notes. Other slide content is kept
// in the real Store unchanged. Do not render document HTML or active objects.
// Host supplies localized labels and controls access to the session channel.
export function mountProtectedEditor<D extends EditorDoc>(root: HTMLElement, session: EditorSession<D>, labels: EditorLabels, delay = 2500, extension?: EditorExtension<D>, lifecycle?: (doc: D, index: number, action: SlideAction) => number) {
  const document = root.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag)
  const button = (text: string) => { const b = make('button'); b.type = 'button'; b.textContent = text; return b }
  const title = make('input'); title.type = 'text'; title.setAttribute('aria-label',labels.title); title.maxLength=256; title.autocomplete = 'off'; title.spellcheck = false
  const notes = make('textarea'); notes.setAttribute('aria-label',labels.notes); notes.autocomplete = 'off'; notes.spellcheck = false; notes.rows = 12; notes.maxLength=100000
  const titleLabel = make('label'); titleLabel.append(document.createTextNode(labels.title), title)
  const notesLabel = make('label'); notesLabel.append(document.createTextNode(labels.notes), notes)
  const previous = button(labels.previous), next = button(labels.next), save = button(labels.save), close = button(labels.close)
  const slide = make('p'), status = make('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite')
  let index = 0, closed = false, playing = false
  let lastReported: SaveState | 'saving' = session.status()
  let extra: ReturnType<EditorExtension<D>> | undefined
  const extraRoot = make('section')
  const report = (state: SaveState | 'saving') => {
    if (closed) return
    lastReported = state
    status.textContent = state === 'saving' ? labels.saving : labels.states[state]
    const blocked = playing || session.store.readOnly || state === 'denied' || state === 'closed' || state === 'conflict'
    const changedPermission = title.readOnly !== blocked
    title.readOnly = notes.readOnly = blocked
    if (changedPermission) extra?.refresh()
    save.disabled = blocked || state === 'saving'
    if (lifecycle && (changedPermission || playing)) slide.dispatchEvent(new Event('forge-slide-state'))
  }
  const auto = createProtectedAutosave(session, report, delay)
  const changed = () => { auto.changed(); if (lifecycle) slide.dispatchEvent(new Event('forge-slide-state')) }
  const refresh = () => {
    title.value = session.store.doc.title
    notes.value = session.store.doc.slides[index]?.notes ?? ''
    slide.textContent = labels.slide + ' ' + (index + 1) + ' / ' + session.store.doc.slides.length
    previous.disabled = index === 0; next.disabled = index >= session.store.doc.slides.length - 1
    extra?.refresh()
    if (lifecycle) slide.dispatchEvent(new Event('forge-slide-state'))
  }
  const edit = (field: 'title' | 'notes') => {
    if (closed || playing || session.store.readOnly || title.readOnly || notes.readOnly) return
    const current = session.store.doc.slides[index]
    if (field === 'notes' && !current) return
    try { session.store.commit(() => {
      if (field === 'title') session.store.doc.title = title.value
      else current.notes = notes.value
    }); changed() } catch { refresh(); status.textContent = 'Edit refused: sample limit' }
  }
  title.addEventListener('input', () => edit('title'))
  notes.addEventListener('input', () => edit('notes'))
  previous.addEventListener('click', () => { if (!closed && !playing && index > 0) { index--; refresh() } })
  next.addEventListener('click', () => { if (!closed && !playing && index < session.store.doc.slides.length - 1) { index++; refresh() } })
  save.addEventListener('click', () => { if (!playing) void auto.save() })
  const shutdown = async () => {
    if (closed) return
    closed = true; if(lifecycle)session.store.clearHistory?.(); extra?.close(); title.value = ''; notes.value = ''; root.replaceChildren(); await auto.close()
  }
  // Close can lose unsaved edits; host should provide the explicit discard
  // confirmation. Until then the visible close button cannot discard them.
  close.addEventListener('click', () => { if (playing) return; if (!session.store.dirty) void shutdown().catch(() => {}); else status.textContent = 'Save changes before closing' })
  root.replaceChildren(titleLabel, slide, previous, next, extraRoot, notesLabel, save, close, status)
  refresh(); report(session.status())
  if (extension) extra = extension(extraRoot, {
    doc: () => session.store.doc, index: () => index,
    writable: () => !closed && !playing && !session.store.readOnly && !title.readOnly && !notes.readOnly,
    commit: change => { if (playing) throw Error('playback active'); session.store.commit(change) }, changed,
  })
  if (session.store.readOnly) status.textContent = labels.readOnly
  const slides: SlideControls = {
    index: () => index,
    writable: () => !!lifecycle && !closed && !playing && !session.store.readOnly && !title.readOnly && !notes.readOnly,
    canPresent() { return !!lifecycle && !closed && !['conflict','denied','closed'].includes(session.status()) && session.store.doc.slides.length>0 },
    setPlayback(active) {
      if (closed || !lifecycle || (active && !slides.canPresent())) return false
      if (playing === active) return true
      playing = active; report(lastReported); refresh(); return true
    },
    canHistory(direction) { return slides.writable() && !!session.store.canHistory?.(direction) },
    history(direction) {
      if (!slides.canHistory(direction)) return false
      const id = session.store.doc.slides[index]?.id
      if (!session.store.history?.(direction)) return false
      const restored = session.store.doc.slides.findIndex(s=>s.id===id)
      index = restored >= 0 ? restored : Math.min(index,session.store.doc.slides.length-1)
      refresh(); changed(); return true
    },
    navigate(target) {
      if (!closed && !playing && Number.isInteger(target) && target >= 0 && target < session.store.doc.slides.length && target !== index) { index = target; refresh() }
    },
    manage(action) {
      if (!lifecycle || !slides.writable()) return false
      let target = index
      try {
        session.store.commit(() => {
          target = lifecycle(session.store.doc, index, action)
          if (!Number.isInteger(target) || target < 0 || target >= session.store.doc.slides.length) throw Error('invalid slide selection')
        })
      } catch { refresh(); status.textContent = 'Slide operation refused: sample limit or invalid selection'; return false }
      index = target; refresh(); changed(); return true
    }
  }
  return { save: auto.save, close: shutdown, slides }
}
