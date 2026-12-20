// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// The copy this browser keeps between saves, and the offer to take it back.
//
// The kernel owns the storage (kernel/src/autosave.ts: one latest recovery
// copy per docId and a capped version timeline, never written for a sealed
// body). What is left here is when to write, and what may come back.
//
// A SNAPSHOT IS FOREIGN INPUT. It lives in IndexedDB, and on file:// every
// local .bento.html shares one origin, so any other local page can write
// there. A restore therefore goes through parseDoc, the same check a file
// gets, and never brings its own identity or mode: docId, readonly and
// template are the OPEN FILE's, whatever the snapshot says.

import { addVersion, checkpointRecovery, clearRecovery, getRecovery, pruneOld } from '../../kernel/src/autosave.ts'
import { isBodySealed } from '../../kernel/src/save.ts'
import { frozenBy, keepIdentity, parseDoc, type DrawDoc } from './model.ts'
import type { Store } from './store.ts'

const DEBOUNCE_MS = 2500
const VERSION_EVERY_MS = 5 * 60 * 1000

/** What two copies of a drawing are compared by: the content, without the
 *  stamp every save and every edit moves. */
export function contentKey(doc: DrawDoc): string {
  const { modified: _m, ...rest } = doc
  return JSON.stringify(rest)
}

/** A browser-kept snapshot made safe to restore over `live`, or null when it
 *  is not a drawing at all, or is a newer build's, which Store would refuse.
 *  Then nothing is offered. It is not thrown away either, but the next edit
 *  here writes this build's copy over it: there is one per drawing. */
export function gateRestored(json: string, live: DrawDoc): DrawDoc | null {
  const parsed = parseDoc(json)
  if (!parsed.ok || frozenBy(parsed.doc)) return null
  return keepIdentity(parsed.doc, live)
}

/** Per store: cancel a scheduled checkpoint (true when there was one),
 *  schedule one now, or drop a held one, keeping its version if one is due.
 *  Set by wireAutosave; absent for a read-only store. */
const checkpoints = new WeakMap<Store, { hold: () => boolean; schedule: () => void; drop: () => boolean }>()

/** A save is starting: hold the checkpoint the last edit scheduled. Typing
 *  and then saving straight away left it to fire mid-save or just after,
 *  writing a recovery copy of exactly the bytes being saved. The caller
 *  hands the answer to `afterSave`. */
export function holdCheckpoint(store: Store): boolean {
  return checkpoints.get(store)?.hold() ?? false
}

/** The save finished. If it holds the drawing on screen (`savedNow` was
 *  called) the held checkpoint is dropped; otherwise it is put back. An edit
 *  made during the save scheduled its own either way.
 *
 *  DROPPING KEEPS THE VERSION. The checkpoint is the only thing that adds to
 *  the version timeline, so someone who always saves within the debounce
 *  would otherwise never get one. When the throttle says a version is due,
 *  the saved drawing is added as one. True when it was. */
export function afterSave(store: Store, held: boolean, saved: boolean): boolean {
  const c = held ? checkpoints.get(store) : undefined
  if (!c) return false
  if (!saved) { c.schedule(); return false }
  return c.drop()
}

export function wireAutosave(store: Store, offer: (restore: () => void, discard: () => void) => void): void {
  if (store.readOnly) return
  void pruneOld()
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = false
  let lastVersion = 0
  const versionDue = (): boolean => {
    if (Date.now() - lastVersion <= VERSION_EVERY_MS) return false
    lastVersion = Date.now()
    return true
  }
  const write = async (): Promise<void> => {
    if (isBodySealed() || store.readOnly) return
    // ONE CAPTURE for the recovery copy and, when one is due, the kept
    // version: the kernel serializes the drawing once and writes both from
    // it, where two calls serialized it twice.
    await checkpointRecovery(store.doc, versionDue())
  }
  const schedule = (): void => {
    clearTimeout(timer)
    due = true
    timer = setTimeout(() => { due = false; void write() }, DEBOUNCE_MS)
  }
  checkpoints.set(store, {
    hold: () => { const was = due; clearTimeout(timer); due = false; return was },
    schedule,
    drop: () => {
      if (isBodySealed() || store.readOnly || !versionDue()) return false
      void addVersion(store.doc)
      return true
    },
  })
  store.on('doc', schedule)
  void (async () => {
    const id = store.doc.docId
    if (isBodySealed()) { await clearRecovery(id); return }
    const snap = await getRecovery(id)
    if (!snap) return
    const recovered = gateRestored(snap.json, store.doc)
    if (!recovered || contentKey(recovered) === contentKey(store.doc)) return
    offer(
      () => { const again = gateRestored(snap.json, store.doc); if (again) store.replaceDoc(again) },
      () => { void clearRecovery(id) },
    )
  })()
}

/** After a real save the file holds everything: the recovery copy has nothing
 *  left to offer. */
export function savedNow(store: Store): void {
  void clearRecovery(store.doc.docId)
}
