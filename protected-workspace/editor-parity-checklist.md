# UI-1 — editor parity and qualification (v8.3)

Scope: the standalone synthetic plaintext Forge Workspace fixture, not the full original Bento apps or a protected production editor. The protected runtime remains deliberately restricted. Restore capability through the common workspace API and qualified model; do not import arbitrary active HTML, unrestricted network/media, or legacy persistence into the protected renderer to obtain parity.

## Acceptance matrix

| Area | Feature | v8.3 evidence | Next gate |
| --- | --- | --- | --- |
| Shared | Library create, edit/view, close, save revision, save HTML and reopen | Local model/mounted-event pass | Native Chromium download/reopen |
| Shared | Icon toolbar, names, titles, pressed/disabled state | Local icon/mounted-event pass; original Bento SVG vocabulary | Chromium visual and keyboard review |
| Shared | Read-only and unsaved edits | Local mounted-event/model pass | Native browser denial and navigation |
| Shared | Search, rename/organize, persistent revision browsing | Partial title editing; other features pending | Implement through workspace API |
| Shared | Protected persistence, branch/merge, provenance | Backend work separate; not connected | Forge provider and v9 integration |
| Document | Text insertion/deletion, inline marks, font size/family, color/highlight, clear | Local model/mounted-event pass | Browser selection and typing |
| Document | Paragraph styles/alignment/lists, line and paragraph spacing | Local model/mounted-event pass | Browser multi-range selection and keyboard |
| Document | Tables, row/column creation/deletion | Local model/mounted-event pass | Browser table interaction |
| Document | Undo/redo | Local model/mounted-event pass | Native keyboard and selection recovery |
| Document | Page size/orientation/margins, header/footer/numbering | Local model/mounted-event pass | Visual layout; pagination not print fidelity |
| Document | Clipboard cut/copy/paste, IME, images, table resize, print/PDF | Not qualified or not implemented | Explicit bounded support and tests |
| Presentation | Text-box selection, live field typing, add text/shape, geometry, slide navigation, notes | Local mounted-event pass; exact core fix committed | Required Chromium regression |
| Presentation | Pointer drag/resize and double-click focus, thumbnails | Simulated DOM handlers pass; not native mouse/layout qualification | Chromium interaction and layout |
| Presentation | Direct inline on-canvas editing | v8.4 opt-in native textarea; mounted-event PASS | Actual Chromium double-click/typing and layout |
| Presentation | Add/delete/duplicate/reorder slides | v8.5 model/mounted-event PASS | Native browser qualification |
| Presentation | Copy/delete/rotate objects | Pending | UI-3c with protected model validation |
| Presentation | Image insertion, broader shapes, presentation mode | Pending in combined sample | Safe subset of mature Bento components |
| Performance | Large-deck thumbnails, media, edits and memory | Not qualified for v8.3; sample limits remain | Measure bounded workloads against baseline |

Original Bento has a richer model (including layouts, media, SVG, chart, table, code and embed types); this table is a prioritized gap checklist, not a claim of complete upstream feature enumeration. Reference original icons: main `slides/src/icons.ts` blob 75c369e508b372f9ff0fe4770535e9f0308e6103 and `type/src/icons.ts` blob 2a1ff64ca8e3d1f929ab2ab9866d41986d6f6efc. Unsupported structures must not be silently transformed or lost.

## Exact source handoff

The local v8.3 source overlay has these Git blob hashes. All nine original overlay blobs were transferred exactly; the browser regression was subsequently adjusted for the hidden library and collapsed Insert / table menu. No editor source differs from the delivered v8.3 overlay.

| Path | Git blob | State |
| --- | --- | --- |
| slides/src/protected-canvas.ts | 1ddde2958198d80b44ff66703fd9e0d344a1ee34 | committed |
| protected-workspace/test-fixtures/chromium/browser-combined-workspace.py | b31306255e2a54abf505bf7e8ab207bafd2b1b94 | committed; original overlay da69986ec842978b1988283c33ec65b07e1f4cfb first verified, then selector fixes; syntax checked |
| type/src/protected-flow.ts | 1f3cdd7e04d897fe449c65b5a2a46903bfb5cc06 | committed |
| protected-workspace/test-fixtures/combined-ui-demo.ts | c616f86cfb4edf42f952895dce82c7f344f68431 | committed |
| protected-workspace/test-fixtures/office-icons.ts | d782412c5569cac6f3ce7e3c21e1b2ad7fba5a62 | committed |
| protected-workspace/test-fixtures/office-shell.ts | 9cc1358e77fe08c0b401bef49634064e2741c6c6 | committed |
| protected-workspace/test-fixtures/build-combined-ui-demo.mjs | 809626f7595649624de409f88c3ac238b9498b0b | committed |
| protected-workspace/test-fixtures/test-office-actions.cjs | a7b926068d1e3fa610b2ed2a12c823b07078016b | committed |
| protected-workspace/test-fixtures/test-office-icons.cjs | e0642ea1f0d38251edc6c52204ed0240ce522056 | committed |

Local evidence: Node 22.16.0 / TypeScript 5.8.3 strict compile and 58/58 model and mounted-event tests PASS; rebuilt HTML SHA256 `1c66b6c136dbea606e78a6be7e2091bad96e04a5c0053282b5922eb86185830e` exactly matches delivered v8.3. These results are for the locally reconstructed fixture with all nine original overlay hashes verified against the branch; not a full checkout qualification. Browser navigation previously failed with ERR_BLOCKED_BY_ADMINISTRATOR; no bypass, native layout/selection/drag/rendering NOT RUN. Existing fleet `browser-combined-workspace` required gate now tests slide text entry, added boxes, geometry and save/reopen. The `combined-ui-fixture` explicit copy list now includes both new office tests. Run full checkout fleet qualification and retain browser evidence. Require no skipped/blocked gates for UI-2 acceptance. Native fleet tests must run on an authorized fleet host, not GitHub-hosted CI.

## Order

1. DONE: exact overlay transfer and both office icon/mounted-event tests in required `combined-ui-fixture` gate; local rebuild matches the delivered artifact byte-for-byte. Full checkout/pinned fleet build remains to qualify.
2. Run fleet browser qualification of the actual packaged HTML; fix selectors or real interaction failures, do not classify skipped tests as PASS.
3. Restore original editing capability in small independently tested slices. Prioritize direct slide text editing and slide lifecycle, then document selection/clipboard/pagination. Reuse mature components only after auditing their dependencies and restricting them to the workspace contract.
4. Measure large-workload performance and connect shared protected persistence when Forge PQ provider and authority are qualified.

No merge, deployment, protected enablement, or new artifact version in this slice.

## UI-1 closure

All seven outstanding files are now committed at the original overlay blob hashes. Strict TypeScript compile, 58/58 model/mounted-event tests (no skips), Python browser-test syntax and byte-identical HTML rebuild repeated successfully on the reconstructed local source. Fleet gate includes both new test files. Browser test adjusted to include the hidden library export button in disabled-state checks and open the collapsed Insert / table menu before using it; native execution remains NOT RUN. UI-1 source transfer complete; UI-2 full fleet Chromium execution and result review required before any graphical qualification claim. No new HTML version, merge, deployment or protected enablement.


## UI-2 handoff and UI-3a — direct on-slide editing (v8.4)

No combined status or PR fleet evidence was posted for v8.3 head 73739698abe8c8a6b12c6f2487624a6951007581 when checked. No host-execution connection in this session; administrator policy continues to block local Chromium navigation. UI-2 remains open and no browser PASS is claimed. Use the existing protected-workspace/qualify-fleet.sh on an authorized, unprivileged eligible fleet host with clean, exact pinned Bento and Forge checkouts, locked dependencies, approved Chromium and a fresh evidence directory outside both checkouts. Retain identity.log, results.tsv and browser/combined-fixture logs; report actual blocked/failed gates, no policy bypass or displacement of running fleet work.

UI-3a implemented locally and transferred exactly. The combined preview opts into a static native textarea inside a bounded SVG foreignObject; other callers without inlineText keep the existing properties-field path. No document-provided HTML or new network/CSP capability. Supported plain text only; same canEditCanvas/editCanvas and sample model validation. Double-click/captured double tap or keyboard Enter activates; accepted input commits immediately, stable node while typing, property field synchronized. Escape/Ctrl-Enter or blur finishes (not discard). Navigation, permission changes and close retire the active editor; stale event cannot write another slide. Existing add-text field behavior preserved. Not full upstream rich text, browser layout, IME or native selection qualification; no new production renderer enablement. Actual local strict TS 5.8.3, Node 22.16.0, 60/60 model and mounted-control tests PASS, including two new tests covering stable field, escaping, invalid input, stale navigation, view denial, captured double tap, save while active and blur. Browser regression now explicitly checks native double-click, direct typing, Escape and reopened value; Python syntax PASS, native execution NOT RUN. CSP script hash verified; network policy unchanged. HTML 217608 bytes SHA256 ffb0a9c8e6a5002b7e89edd801e310515130d8efd0466ee32fe3caf281113eaf. Exact tested source blobs:
- slides/src/protected-canvas.ts ac91700631ec2849755ff200768abafa658b7ebd
- protected-workspace/test-fixtures/combined-ui-demo.ts 2e8f44b38184503b2667fe348a67e1e26713dc6f
- protected-workspace/test-fixtures/office-shell.ts 6e29d9d90eedb5819ea716050204af91e2d7b397
- protected-workspace/test-fixtures/test-office-actions.cjs c6b7033131e66be62a82e3bab44dbd142356a322
- protected-workspace/test-fixtures/chromium/browser-combined-workspace.py e982c3110350123256825e27c3ab9bba9c34befd

Next UI-2 fleet qualification and UI-3b bounded slide lifecycle (add/duplicate/delete/reorder), preserving stable identities, current selection and save/reopen. No protected persistence, merge or deployment.


## UI-3b — bounded slide lifecycle (v8.5)

Added opt-in sample-only lifecycle controller with direct thumbnail navigation by stable slide identity, add after selection, duplicate independent slide and elements with fresh IDs, move up/down preserving IDs, delete with selection-bound confirmation and last-slide guard. Existing 50-slide, 100-element/slide and sample size limits unchanged; store validates complete candidate and rolls back on error. Same-index replacement resets canvas selection and retires stale inline editor. Controls obey read-only/blocked state. Reconciled previously untransferred title/notes accessible labels, length limits, invalid-edit recovery and dirty-close notice in protected-editor.ts. Other callers do not opt into structural edits. No drag-to-reorder, presentation undo/redo or protected production enablement.

Local reconstructed fixture: strict TypeScript PASS; 63/63 Node model/mounted-event tests PASS, no skips (three new); Python browser test syntax PASS. Tests cover independent duplication, note/content preservation, stable identity moves, confirmed/cancelled/stale deletion, boundary/50-slide refusal without revision change, stale inline input and read-only, save/reopen. Browser regression extended for lifecycle and persistent order, native NOT RUN. HTML 222559 bytes, SHA256 fb88b10657fab23895eba0f4ea1389974b1d0f3fe6e7bf14db67ca10e00c3fc4, script CSP hash verified. Eight exact tested blob hashes:
- slides/src/protected-editor.ts 82be0fcc2538d7ac9cbd65d238798ee74650a1f5
- slides/src/protected-canvas.ts 9ee0e6d2d30b108be5818b6cbe5dde4bf5be2b77
- protected-workspace/test-fixtures/combined-ui-demo.ts 7d7a7c7108d9e707076d89de17668f5a461e6053
- protected-workspace/test-fixtures/office-icons.ts f91bb80e7079212ae9586fffa6f9412ea2c6d2ce
- protected-workspace/test-fixtures/office-shell.ts e97803f09f7261054c4fded6f626ee9560e85110
- protected-workspace/test-fixtures/test-office-actions.cjs b53751fd090f6d1e410c24eb678a8f8ebb697043
- protected-workspace/test-fixtures/test-combined-ui-demo.cjs 968002de3285afe6a1883447e1d7bd8c9da3a090
- protected-workspace/test-fixtures/chromium/browser-combined-workspace.py 56123e72d097ec3e002cb24a8a60871ac8a64558

No fleet status/evidence on preceding checked head, no host-execution connection; UI-2 stays open. Next UI-3c object duplicate/delete and geometry, then image insertion with bounded validated asset handling; native browser qualification remains mandatory. No merge/deployment.
