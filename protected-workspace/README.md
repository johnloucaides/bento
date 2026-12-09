# Protected workspace client contract spike

Related: [Forge #1933](https://github.com/johnloucaides/forge/issues/1933), [Forge PR #1934](https://github.com/johnloucaides/forge/pull/1934).

This isolated, non-shipping synthetic provider explores the provider-neutral library list/search/open/inspect/close shape with two independent scoped clients and logical object graphs. It uses only in-memory fixture metadata; no real document bytes, keys, authentication, storage, encryption, sync, network or isolation. The test actor and role checks model expected broker behavior, not an actual trust boundary. Never use for protected data. Existing bento HTML, kernel, save, autosave and sync are unchanged.

Run `node protected-workspace/test-local-provider.mjs` from the root. The first author run executed the same provider and test function bodies in an isolated JavaScript runtime before committing (9 checks passed); Node on an actual checkout, full build and browser integration remain NOT RUN.

Next: implement trusted Forge catalog and opaque ciphertext persistence after formal requirement allocation, specify the broker IPC and provider adapter, connect library UI and inspector in protected mode, then qualify real KAS and confinement. Remote provider is out of scope.

## Durable revision-store spike

`revision-store.mjs` is a separate host-side SQLite prototype, not yet wired to the catalog, UI or Forge broker. It accepts only marked synthetic fixtures (a safety reminder, not an authorization boundary). Immutable revisions, parent references, atomic head changes, compare-and-swap, idempotent operation retries and SHA-256 corruption detection. The hash does not authenticate a maliciously modified database. No real ciphertext, policy, authorization, key custody or adversarial rollback protection. Node 22.16.0 `node --test protected-workspace/test-revision-store.mjs`: 7 passed, 0 failed/skipped on locally reconstructed files; their Git blob SHA-1 values exactly match the fetched committed files. SQLite API experimental warning on Node 22.16.0. Reopen and transactional fault injection tested; process kill/power loss, full checkout, browser and fleet NOT RUN. The 16 MiB fixture limit is not a proposed production limit. Next: allocate Forge IDs on an eligible checkout, reuse #1363/#1364 catalog primitives, implement authenticated broker IPC and wire real OpenTDF encryption before persistence, then connect Bento's local catalog and inspector. No remote transport.

## Turn 6 — protected slides document controller (partial)

The shipped standalone format and boot, editor, kernel, self-save, update, sync and performance paths are unchanged. The new opt-in `slides/src/protected-document.ts` uses a host-supplied, already scoped WorkspaceChannel (open/commit/close). It tracks exact document identity and revision, one pending snapshot, stable operation ID on uncertain acknowledgement, single-flight writes, dirty state based on the Store mutation counter, and explicit conflict/denied/closed states. It cannot itself acquire credentials, choose workspace paths, persist to browser storage, download HTML or contact a KAS. This is a client contract, not an authentication or confinement boundary. On close the host must destroy the renderer compartment; dropping references is not secure erasure. Crash recovery reopens the last durable host revision; the pending browser snapshot and its operation ID are volatile and may be lost. No automated conflict merge, background sync or autosave yet.

`slides/src/protected-slides.ts` wires the actual slides parseDoc, guardOpenedDoc and Store into the generic controller, keeps the document identity returned by the host, rejects existing collaboration/blob state in this narrow preview, and generates opaque 128-bit operation IDs. It intentionally does not run from main.ts or mount the ordinary Editor. It is not a full untrusted content validator or a protection boundary. Go WorkspaceRevisions needs a host IPC adapter mapping the authenticated workspace, documentId and revision to the client contract, with correlated operation receipts and explicit denied/conflict responses. The host must independently validate content identity, permissions and operation scope; client checks cannot establish these properties. Explicit import of existing documents and credential stripping need their own trusted workflow.

Source trace on base of this branch:
- slides/src/main.ts: ordinary boot reads embedded JSON, starts theme/network/relay, calls Editor, starts SyncSession and publishes window.bento scripting API. Protected boot must be a separate, trusted entry path with no legacy fallback.
- slides/src/editor/editor.ts: constructor calls wireAutosave and wires paste/context menu/chart syncing. runAutosave calls checkpointRecovery and optional writeDocumentRevision; manual save calls saveFile then checkpoints, sharing and web notes. Protected mode must route manual and debounced autosave to the controller and bypass legacy recovery, version/handle storage, sync and update.
- slides/src/save.ts delegates to kernel after font/schema/asset preparation. kernel/src/save.ts supports shell serialization, file picker, download, copies, backups and retained handles. Protected mode must disable these plaintext output paths, including print/clipboard/AI/exports, and not serialize a protected document into the standalone shell. Do not change the frozen #bento-doc splice contract.
- The OS/browser host must enforce confinement independently, including network, storage, permissions and external launch; feature gating in the app is not a sufficient security boundary.

Evidence: Node 22.16.0, TypeScript 5.8.3. Isolated strict compilation and 8/8 controller tests PASS. Tested Git blob hashes match committed slides/src/protected-document.ts 7da7a41e5b2ab216fe0e201cf7c6ed24157828fe and protected-workspace/test-protected-document.cjs 9b9a687c4326e24b8043819f6086fc8989921b4c. Tests use a synthetic in-memory channel and structural store, not the live Forge broker or real slides model. Reproduce from repo root:

```sh
tmp=$(mktemp -d)
tsc --strict --target ES2022 --module commonjs --outDir "$tmp/out" slides/src/protected-document.ts
cp protected-workspace/test-protected-document.cjs "$tmp/test.cjs"
node --test "$tmp/test.cjs"
rm -rf "$tmp"
```

Added full-checkout rig `node scripts/test-protected-slides.ts` using the real parser/Store with a synthetic channel; NOT RUN (full checkout unavailable). Full slides typecheck/build/browser and SDK/Go 1.25/live KAS qualification remain NOT RUN. No shipped UI, actual encrypted editor round trip or preview admission. Next: complete protected editor boot and explicit host IPC, wire manual save and debounced autosave, disable legacy persistence/export/collaboration paths and verify full browser integration, then Workspace Library and Object Inspector. Keep #920 real KAS entitlement qualification as a release-blocking dependency; no lowering TLS or token requirements.
