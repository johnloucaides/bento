# Protected document review: next implementation slice

Status: proposed design, not an implemented or admitted review service. Scope: Bento #85 / Forge #1934. Existing protected revision persistence seals the authenticated broker subject, parent, operation ID, and bytes in each revision envelope. The native Bento Type author name, by contrast, is a self-asserted localStorage value. Do not use that value for protected review attribution.

## Requirements

| ID | Requirement | Acceptance evidence |
| --- | --- | --- |
| R.TYPE.REVIEW.1 | Author and event time come from the trusted broker session, never renderer input. | Forged actor/time fields denied; authenticated subject in encrypted receipt. |
| R.TYPE.REVIEW.2 | Review actions bind workspace, exact base revision, stable block ID, operation ID and bounded text selection. | Stale head, missing block, replay with changed arguments, cross-workspace and view-only cases fail closed. |
| R.TYPE.REVIEW.3 | Comment creation, reply, resolution and review decisions are explicit typed mutations, not an arbitrary client replacement of review history. | Generic document commit cannot add, edit or erase review metadata; review action requires its own policy check. |
| R.TYPE.REVIEW.4 | A content change may shift review anchors, but never silently erase authorship or history. | Paragraph split/join, table row/column deletion, undo and remote revision change cases preserve or explicitly orphan anchors. |
| R.TYPE.REVIEW.5 | Atomic persistence and idempotence use the existing revision transaction boundary. | Concurrent edit conflict, uncertain receipt and exact retry tests; no second review event on retry. |
| R.TYPE.REVIEW.6 | Inspector displays logical review objects without their text, and does not claim separate encryption until object broker integration. | Metadata-only inspector test; authorization checked on every access. |

## Implementation order

1. Add a trusted review event schema and an internal revision-transaction validation/transform hook. Bind the current authenticated subject and base under the revision lock. Persist the review event and new document revision atomically. Define deterministic replay for broker-assigned metadata using the existing operation ID. Do not issue an identity claim from the renderer.
2. Implement bounded comment create/reply/resolve operations first, with explicit review authorization distinct from ordinary document writing. Keep existing comment-free documents compatible. Reject renderer-supplied review metadata through normal document commits; validate imported review data separately, and initially refuse it.
3. Integrate read-only review presentation and comment commands into the protected surface. Reuse Bento Type anchor arithmetic only after testing its transformations at the trust boundary. Establish explicit behavior for deleted cells and orphaned anchors.
4. Implement tracked changes after comment actions are qualified. Authoritative insert/delete attribution and accept/reject must be broker-validated; existing `ins`/`del` marks are currently prohibited and must remain so until that gate exists. Never expose standalone author prompting, browser recovery or collaboration capability.
5. Exercise concurrent reviewers, view/read/write/review authorization, revocation, exact replay, save/reopen, inspector and fleet tests. Current preview owner-only registry is not multi-user admission; proving two reviewers requires a qualified shared authorization service.

The document profile remains unchanged by this design. This is not a claim of cryptographically signed comments or per-object encryption. Review history must later map to Forge Workspace object/provenance services rather than becoming a competing authoritative history.


## Slice 5b implementation record

The protected revision envelope now supports comment creation, replies, and terminal resolution events. A thread ID is its creation revision. Its original anchor is the parent revision plus stable block ID and UTF-16 range; later edits do not rewrite the historical anchor. ReviewSnapshot returns the state as of the requested revision, not subsequent replies or resolutions. It does not claim current-text anchor mapping.

Policy actions: metadata/read (existing), review.read (history retrieval), write + review.read + review (create/reply), and additionally review.resolve (resolve). The preview host registry is still owner-only. Resolution does not imply document approval; re-opening resolved threads is not yet supported.

The initial ancestry scan is bounded to 512 revisions and 64 MiB cumulative document plaintext. It returns an explicit error without partial history when exceeded; new review events are refused if they would exceed these bounds. Ordinary content commits may eventually push the head beyond the scan budget; old revision snapshots remain available within the bound. This is a deliberate preview limitation, not an acceptable production scalability property. Replace the scan/reseal model with a broker-protected review event index and independently encrypted objects before production. Older broker binaries must not be admitted as writers of review-bearing workspaces.

Local qualification on Linux Go 1.23.2: 16/16 named subtests passed under `go test -race -v .` in an isolated reconstruction, with no race report. Exact Git blobs: document_review.go 1332f4012347d7d00360321e8efab6e082a3c68a; revision_persistence.go 899baee22b599aaac71d8fe10174a5c0f88f0136; text_profile.go d6f059c71104ec5ef9b5258a7d18cb1f1760976d. Test-only errChannel declaration, generated-key AES-GCM and synthetic alice/bob subjects and policy callbacks. Cases: reply, exact retry, changed retry, different actor, ordinary commit collision, denied action, resolve, resolve retry, historical snapshots, resolved thread refusal, stale base, missing thread, denied read, revocation during read, scan count budget, unchanged document and no known plaintext comment on disk. These are not identity-provider, real KAS, host policy integration, full SDK, or fleet qualification. Full Git checkout remains blocked by GitHub DNS resolution; host tests committed but not run in this environment.

Next: bind a minimal graphical review RPC to the selected workspace and revision, with a clean-edit gate and revision advance on acknowledged mutations. Do not expose trusted supervisor methods directly. Qualify the graphical review workflow and stale/uncertain receipt handling; then add current anchor mapping and tracked changes. No deployment or admission.


## Slice 5c graphical review integration (draft)

The document-only editor channel now accepts `review.list` (no parameters), `review.create` (base, operation, blockId, from, to, text) and `review.act` (base, operation, thread, kind, text). No workspace selector, author, timestamp or historical revision selector is accepted. Both graphical bridge and scoped dispatcher validate requests; the existing host review policies still apply. Listing is bound to the channel's selected/acknowledged revision. Snapshot serialization has an additional 512 KiB reply limit. Catalog/inspector roles, unopened channels, presentations and view-only mutations are refused.

The shared client controller serializes save/review operations and advances its base only on a validated receipt. Review mutations require a clean saved document. An uncertain response retains the exact operation for retry, prevents additional saves and locks the edit surface; if transport is destroyed or permission denied, close/reopen to reconcile. The UI renders comments as inert text in a sidebar, supports selected-text comments, reply and resolve, and labels anchors as historical. Current-text remapping and graphical highlighting are not included. Policy denial after a mutation is conservatively treated as requiring reopen. No local author name or standalone sharing/recovery is used.

Local verification this slice: Node 22.16.0, strict TypeScript compile of controller and review channel PASS; Node test runner 3/3 PASS (clean-edit/view refusal, exact retry, save blocked until review acknowledged, revision advancement and malformed snapshots). Reconstructed exact committed blobs: protected-document.ts 964341249842cd27ade5cbe32b06b9cefcf8a474; protected-review-channel.ts 1d7e2a33c7819c5963344b86f08ac679d24f5652; test-protected-review-controller.ts 5f9108acbb209eb7200e126ead0c865ebdcd1652. Type-only GraphicalExchange declaration copied for isolated compile; the full graph, UI, native broker integration and fleet are NOT RUN. GitHub DNS failed again on direct git ls-remote. Scoped native workflow and role-boundary regression source added, not executed. No new live deployment or Forge pin.

Next: qualify the synthetic native/Chromium document workflow, correct full-checkout build regressions, and implement safe anchor remapping on subsequent content edits before adding tracked changes. Do not treat source-only implementation as a production authorization or isolation result.


## Slice 5d conservative current anchor projection

Review snapshots now derive Current (mapped/changed/deleted) from authenticated revision history, leaving original AnchorRevision, BlockID, From and To immutable. For the same stable block, unchanged text preserves the anchor; a minimal single-span change shifts an anchor in the certainly unchanged suffix or preserves it in the certainly unchanged prefix. Overlapping prefix/suffix matches due to repeated text are treated as ambiguous. UTF-16 endpoints must be valid, including surrogate-pair boundaries. A deleted block or changed/ambiguous anchor has no coordinates and is not automatically reattached on later identical text or reused ID. Mapping is conservative snapshot inference, not proof of edit intent. Split/merge can preserve an anchor on a retained ID only when its text is unambiguous; migration to a different block, undo-driven reattachment and multiple disjoint edits require future explicit edit-operation provenance.

The review sidebar labels unavailable mappings and provides Go to current passage only at a matching saved revision. This is a selection/navigation action, including view mode, not a grant of edit authority. The client checks projected coordinates and actual rendered text before selection; unsaved changes disable navigation. No document mutation, new stored plaintext index, or independent review ciphertext is introduced.

Actual isolated qualification: Go 1.23.2 Linux, GO111MODULE=off go test -race -v .: 13/13 named projection cases passed. Copied the exact anchorBoundary/unchangedAnchorEdges/projectAnchor excerpt (1536 ASCII bytes, FNV-1a b21dc127) from committed document_review.go blob a14df7f6589a4512bdeab0cba0b16c3ca2e5f64b, with the projection struct and test harness. Initial run 11/12 passed; the retained-prefix case incorrectly expected a repeated final character to be unambiguous; corrected the expectation, added explicit ambiguous-edge coverage, and reran 13/13. No code change to weaken the mapper. The same cases and a historical multi-revision integration test are committed; the integration test and updated decoder/browser tests were not executed. Full checkout still fails GitHub DNS resolution (git ls-remote verified). Full broker, TS graph, Chromium, KAS and fleet qualification remain pending.

Next: explicitly typed broker-authorized tracked-change proposals and accept/reject decisions, using the same immutable review transaction boundary; maintain fail-closed behavior on stale proposals. Before preview admission, qualify full document workflow and provenance-aware structural anchor mapping. No merge, pin or deployment.
