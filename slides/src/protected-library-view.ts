import { createProtectedLibrary, type LibraryProvider, type LibraryState, type WorkspaceEntry } from './protected-library'

// Labels supplied by the host; no changes to standalone app localization.
export interface LibraryLabels {
  heading: string; search: string; refresh: string; more: string; view: string; edit: string; close: string; empty: string
  states: Record<LibraryState, string>
  availability: Record<WorkspaceEntry['availability'], string>
}

// A metadata-only view; launching is a host action, not a document import.
export function mountProtectedLibrary(root: HTMLElement, provider: LibraryProvider, labels: LibraryLabels) {
  const doc = root.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K) => doc.createElement(tag)
  const button = (label: string, act: () => void) => {
    const b = make('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', act); return b
  }
  const heading = make('h1'); heading.textContent = labels.heading
  const form = make('form'), field = make('input'), label = make('label')
  field.type = 'search'; field.maxLength = 256; field.autocomplete = 'off'; field.spellcheck = false
  label.append(doc.createTextNode(labels.search), field)
  const submit = make('button'); submit.type = 'submit'; submit.textContent = labels.search
  form.append(label, submit)
  const status = make('p'); status.setAttribute('role', 'status')
  const list = make('ul')
  const refresh = button(labels.refresh, () => { void controller.search(field.value) })
  const more = button(labels.more, () => { void controller.more() })
  const close = button(labels.close, () => { controller.close(); root.replaceChildren() })
  const controller = createProtectedLibrary(provider, render)
  function render() {
    const v = controller.view(), busy = v.state === 'loading' || v.state === 'launching'
    status.textContent = v.state === 'ready' && !v.entries.length ? labels.empty : labels.states[v.state]
    field.disabled = submit.disabled = refresh.disabled = busy
    more.disabled = busy || !v.more; more.hidden = !v.more
    list.replaceChildren()
    for (const row of v.entries) {
      const item = make('li'), title = make('strong'), info = make('span')
      title.textContent = row.title; info.textContent = labels.availability[row.availability]
      const view = button(labels.view, () => { void controller.launch(row.id, 'view') })
      const edit = button(labels.edit, () => { void controller.launch(row.id, 'edit') })
      view.disabled = busy || row.availability === 'remote'; edit.disabled = view.disabled || !row.canEdit
      item.append(title, info, view, edit); list.append(item)
    }
  }
  form.addEventListener('submit', e => { e.preventDefault(); void controller.search(field.value) })
  root.replaceChildren(heading, form, refresh, status, list, more, close)
  void controller.search('')
  return { close: () => { controller.close(); root.replaceChildren() } }
}
