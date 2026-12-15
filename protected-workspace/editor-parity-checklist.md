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
| Presentation | Direct inline on-canvas editing | Not implemented; field in properties panel | UI-3/4 |
| Presentation | Add/delete/duplicate/reorder slides, copy/delete/rotate objects | Pending | UI-3/4 with protected model validation |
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
