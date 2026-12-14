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
