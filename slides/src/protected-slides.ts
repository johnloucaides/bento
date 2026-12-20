// Opt-in protected client integration with the real slides data model.
// Deliberately not called from main.ts or the ordinary Editor constructor.
// Mount only after the independent host confinement and protected editor
// entry point are qualified. No file-picker, collaboration, export or recovery
// adapter is exposed here.
import { FORMAT, parseDoc, type BentoDoc } from './model'
import { guardOpenedDoc } from './restoregate'
import { Store } from './store'
import { openProtectedDocument, type WorkspaceChannel } from './protected-document'

function checkProfile(doc: BentoDoc): void {
  if (doc.format !== FORMAT || !doc.docId || doc.template || doc.collab || doc.blobs) {
    throw new Error('document unsupported in protected preview')
  }
}

function decode(json: string): BentoDoc {
  const doc = parseDoc(json)
  if (!doc) throw new Error('invalid slides document')
  checkProfile(doc)
  // Refuse rather than silently persist normalization of suspicious fields.
  if (guardOpenedDoc(doc).length) throw new Error('document requires review before opening')
  return doc
}

function encode(doc: BentoDoc): string {
  checkProfile(doc)
  return JSON.stringify(doc)
}

function operationID(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

export function openProtectedSlides(channel: WorkspaceChannel) {
  return openProtectedDocument<BentoDoc, Store>(channel, decode, doc => new Store(doc), operationID, encode)
}
