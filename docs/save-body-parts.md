# Phase 7b — bounded plaintext document body parts

_jlbento document: written by John Loucaides for the jlbento fork
([johnloucaides/bento](https://github.com/johnloucaides/bento)); PR and issue
numbers refer to that repository._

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


## Phase 7d — backpressured native file output and Slides autosave

Prepared plaintext HTML is now a re-iterable bounded fragment source, not a
composite Blob allocated at preparation time. On an unhosted, genuine native
FileSystemFileHandle with an abort-capable writable, each fragment is written
and awaited before the next is constructed. Shell fragments use the same
surrogate-safe boundaries as document fragments. The maximum emitted fragment
is 256 Ki UTF-16 code units (at most 1 MiB UTF-8); no complete output Blob is
required on that path. Downloads and unhosted non-native handles still receive
a composite Blob. Announced hosts, encrypted saves and unsupported document
formats retain the original full-string serialization.

Slides automatic write-back now uses the same kernel document writer and the
same schema/font/asset preparation as manual save. The existing revision queue,
disk-conflict stamp checks, saved acknowledgement and explicit update/export
paths retain their semantics. The seal revision is checked before every
fragment and before closing the writable; a failed write attempts abort and
does not acknowledge a successful save. A close already in progress cannot be
revoked. This is not cross-tab encryption coordination.

The existing packaged Slides browser rig keeps its composite Blob and revision
tests and adds an isolated secure-origin OPFS case: a genuine native file
handle returned by a substituted picker, real native writable operations,
instrumented fragment sizes and outstanding writes, automatic write-back,
injected second-fragment failure/abort, and reopening the committed HTML.
This is browser filesystem qualification, not a user-selected physical file
benchmark. CI pending. Real 141 MB browser memory/latency, encrypted streaming,
other app autosave adoption and other export paths remain outstanding.

## Phase 7e — projected portable document exports

Slides present-only, audience, reader, invite and template HTML copies now
use the same bounded encryption-aware document writer as manual saves. The
existing projections and capability stripping run first, and the Slides
facade preserves schema/font/unused-asset preparation. Present-only and
template copies detach containers without a whole-document JSON round trip.
The copy entry point fixes picker purpose to share and keepHandle to false;
raw-HTML update and backup APIs remain unchanged. Native eligible plaintext
copies stream; downloads/non-native handles use multipart Blobs; encrypted
and announced-host output retains legacy serialization. No change to copy
credentials, file format or target handle semantics intended.

Qualification adds source guards for all five export routes and the share
purpose, plus DOM copy tests for byte equivalence, sealed output, cancellation
and handle isolation. Existing share projection/security regressions remain.
CI pending; actual 141 MB browser heap and latency, encrypted streaming and
other export formats are not qualified here. Next prioritize representative
large-deck end-to-end qualification and remaining recovery activation gates.

## Sealed output in parts

A document sealed by a password or by its own key goes the same way
(`prepareSealedHtml`): encoded into one buffer from these parts, encrypted as a
whole, and written as base64 fragments. Announced hosts still get one string.
See docs/DECISIONS.md, 2026-12-24.
