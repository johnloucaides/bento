# Phase 7b — bounded plaintext document body parts

The kernel now has a prepared plaintext body iterator, preserving the existing docText JSON byte layout (top-level assets last). Capture serializes the metadata once and retains immutable asset string references; subsequent iteration quotes asset values in slices and emits at most 262,144 UTF-16 code units per part. Surrogate pairs stay intact across boundaries, including when independently encoding each part to UTF-8. Raw-text escaped parts preserve the existing less-than escape convention. Unsupported top-level data or asset shapes return null for the legacy fallback. The entire metadata JSON is still materialized; nested media outside the top-level assets map is not optimized here.

Qualification: the registered doc-layout rig compares exact JSON and escaped bytes for boundary Unicode, control characters, hostile keys, empty/absent assets, and subsequent live edits. A 1,487-slide synthetic ~141 MB fixture compares the streamed SHA-256 digest to legacy docText and asserts zero complete asset-map serialization and the part-size limit. CI pending.

This is a prepared-body primitive only; it does not change production saving, encrypted serialization, host write contracts, or the portable format. Next: safe shell splice with independent preview/title veto, multipart Blob/native write integration, fallback for encrypted and legacy host saves, failure/close handling, actual browser save/reopen qualification. The recovery activation gates remain separate.

## Phase 7c — multipart portable HTML for ordinary manual saves

The canonical generated plaintext path prepares bounded document body parts,
serializes the existing shell with a unique small placeholder, validates the
placeholder is the only matching slot and is inside the document script, and
replaces that slot with escaped parts in a composite HTML Blob. The shell's
existing preview, title, managed-block and script-count checks are preserved.
The multipart path requires a canonical non-envelope format, no active seal,
and no announced host. Other formats, encrypted output and legacy host
polyfills retain the full-string serializer. The regular manual save, Save a
copy and browser download path consume the resulting Blob without joining it
into a complete HTML string. Auto-save write-back, update and other exports
remain on the full-string path for now.

A monotonic in-page seal revision invalidates multipart output if the seal
changes during preparation or while the save awaits picker/handle/write.
Before closing a writable, the guard is rechecked; failure attempts abort
where supported and propagates the error. This cannot cancel an already
started close or undo a download, and is not cross-tab seal authorization.
The output is a complete composite Blob, not yet a backpressured native
stream: encoded bytes can still accumulate in browser Blob storage, and
metadata and preview/shell markup remain whole strings.

Qualification: the encrypted-title rig adds plaintext multipart vs legacy
whole-file equality, replacement of old body, encrypted and ambiguous format
fallback (DOM-dependent rows). The packaged Slides save-queue browser rig
requires the actual first manual save to construct a composite HTML Blob,
then verifies the usual in-flight revision and dirty-state behavior. CI
pending. No actual 141 MB browser heap or disk performance claim yet.
Next: native backpressured writing and auto-save adoption, plus browser tests
of large saves, interrupted writes, host fallback and seal races.
